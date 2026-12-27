import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import httpx

os.environ["DB"] = ":memory:"
import core
import genie
import server


def mcp_ctx(token):
    request = SimpleNamespace(headers={"authorization": "Bearer " + token})
    return SimpleNamespace(request_context=SimpleNamespace(request=request))


def find_dish(token, predicate):
    u = core.user(token)
    for dish_id, dish in core.D.items():
        rest = core.R[dish["restaurant_id"]]
        if rest["city"] == u["city"] and rest["is_open"] and predicate(u, dish, rest):
            return dish_id
    raise AssertionError("No matching dish found in dataset")


class Phase1RESTAndSecurityTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.app = genie.mcp.streamable_http_app()

    def client(self, base_url="http://testserver"):
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=self.app),
            base_url=base_url,
        )

    async def session_signup(self, client, email, diet="veg", allergens=None, city="Bengaluru", budget=500, address="MG Road"):
        r = await client.post("/api/session/signup", json={
            "email": email,
            "password": "strong-password-123",
            "address": address,
            "diet": diet,
            "allergens": allergens or [],
            "city": city,
            "budget": budget,
        })
        self.assertEqual(r.status_code, 200, r.text)
        return r

    async def legacy_signup(self, client, email, diet="veg", allergens=None, city="Bengaluru", budget=500, address="MG Road"):
        r = await client.post("/api/signup", json={
            "email": email,
            "password": "strong-password-123",
            "address": address,
            "diet": diet,
            "allergens": allergens or [],
            "city": city,
            "budget": budget,
        })
        self.assertEqual(r.status_code, 200, r.text)
        return r

    async def test_browser_session_cookie_only_no_token_in_json(self):
        async with self.client(base_url="https://twiggy.example") as c:
            email = f"session-{id(self)}@twiggy.test"
            r = await self.session_signup(
                c, email, diet="veg", allergens=["peanut"], city="Bengaluru", budget=600, address="Indiranagar 100ft Rd"
            )
            body = r.json()
            self.assertNotIn("token", body)
            self.assertIn("csrf_token", body)
            self.assertEqual(r.headers.get("cache-control"), "no-store")
            self.assertEqual(r.headers.get("x-content-type-options"), "nosniff")

            set_cookies = r.headers.get_list("set-cookie")
            session_cookie = next(x for x in set_cookies if x.startswith("twiggy_session="))
            csrf_cookie = next(x for x in set_cookies if x.startswith("twiggy_csrf="))
            self.assertIn("HttpOnly", session_cookie)
            self.assertIn("SameSite=lax", session_cookie)
            self.assertIn("Secure", session_cookie)
            self.assertNotIn("HttpOnly", csrf_cookie)
            self.assertIn("SameSite=lax", csrf_cookie)
            self.assertIn("Secure", csrf_cookie)

            # Session restore via HttpOnly cookie only (no Authorization header)
            me = await c.get("/api/me")
            self.assertEqual(me.status_code, 200, me.text)
            self.assertEqual(me.headers.get("cache-control"), "no-store")
            profile = me.json()
            self.assertEqual(profile["email"], email)
            self.assertEqual(profile["diet"], "veg")
            self.assertEqual(profile["allergens"], ["peanut"])
            self.assertEqual(profile["city"], "Bengaluru")
            self.assertEqual(profile["budget"], 600)
            self.assertEqual(profile["address"], "Indiranagar 100ft Rd")
            self.assertEqual(profile["csrf_token"], body["csrf_token"])
            for forbidden in ("token", "hash", "salt", "password", "uid"):
                self.assertNotIn(forbidden, profile)

            # Browser session login also omits token in JSON
            login_r = await c.post("/api/session/login", json={
                "email": email, "password": "strong-password-123"
            })
            self.assertEqual(login_r.status_code, 200, login_r.text)
            self.assertNotIn("token", login_r.json())
            self.assertIn("csrf_token", login_r.json())

    async def test_legacy_bearer_endpoints_return_token_without_cookies(self):
        async with self.client() as c:
            email = f"legacy-{id(self)}@twiggy.test"
            r = await self.legacy_signup(c, email)
            self.assertIn("token", r.json())
            self.assertNotIn("csrf_token", r.json())
            self.assertEqual(r.headers.get_list("set-cookie"), [])
            self.assertEqual(r.headers.get("cache-control"), "no-store")
            token = r.json()["token"]

            # Legacy token has no server-side expiry sidecar
            self.assertIsNone(core.get(core.exp_key(token)))

            login_r = await c.post("/api/login", json={"email": email, "password": "strong-password-123"})
            self.assertEqual(login_r.status_code, 200)
            self.assertIn("token", login_r.json())
            self.assertEqual(login_r.headers.get_list("set-cookie"), [])

            # Works with Bearer header
            me = await c.get("/api/me", headers={"Authorization": f"Bearer {token}"})
            self.assertEqual(me.status_code, 200)

    async def test_session_token_server_side_expiration_and_cleanup(self):
        async with self.client() as c:
            email = f"expire-{id(self)}@twiggy.test"
            r = await self.session_signup(c, email)
            token = c.cookies.get("twiggy_session")
            self.assertTrue(token)
            exp = core.get(core.exp_key(token))
            self.assertIsNotNone(exp)

            # Simulate time past server-side expiry; send Cookie header directly so client cookie jar
            # cannot hide the token before it reaches the server.
            with patch("core.time.time", return_value=exp + 1):
                me = await c.get("/api/me", headers={"Cookie": f"twiggy_session={token}"})
                self.assertEqual(me.status_code, 401)
                self.assertIsNone(core.get(core.sha(token)))
                self.assertIsNone(core.get(core.csrf_key(token)))
                self.assertIsNone(core.get(core.exp_key(token)))

            # Legacy token remains valid even far in the future
            legacy_token = core.login(email, "strong-password-123")
            with patch("core.time.time", return_value=exp + 999999):
                self.assertIsNotNone(core.user(legacy_token))

    async def test_invalid_login_unauthenticated_me_and_malformed_auth_header(self):
        async with self.client() as c:
            self.assertEqual((await c.get("/api/me")).status_code, 401)
            bad = await c.post("/api/session/login", json={"email": "nobody@twiggy.test", "password": "wrong"})
            self.assertEqual(bad.status_code, 400)
            self.assertIn("error", bad.json())

            # Sign in with valid cookie, then send malformed Authorization headers
            await self.session_signup(c, f"malauth-{id(self)}@twiggy.test")
            for header_val in ("Bearer ", "Bearer   ", "Basic abc", "Token xyz", ""):
                resp = await c.get("/api/me", headers={"Authorization": header_val})
                self.assertEqual(resp.status_code, 401, f"Expected 401 for {header_val!r}")

    async def test_logout_revokes_only_current_token_and_preserves_other_device_session(self):
        async with self.client() as c1, self.client() as c2:
            email = f"logout-{id(self)}@twiggy.test"
            r1 = await self.session_signup(c1, email)
            csrf1 = r1.json()["csrf_token"]
            token1 = c1.cookies.get("twiggy_session")
            uid = core.key(token1)

            r2 = await c2.post("/api/session/login", json={"email": email, "password": "strong-password-123"})
            self.assertEqual(r2.status_code, 200)
            csrf2 = r2.json()["csrf_token"]

            genie.SESSIONS[uid] = {"history": [{"role": "user", "parts": [{"text": "hi"}]}], "pending": None, "updated": 1}

            # Missing CSRF on cookie logout rejected
            self.assertEqual((await c1.post("/api/logout")).status_code, 403)

            # Device 1 logout preserves Device 2 session and shared chat history
            ok1 = await c1.post("/api/logout", headers={"X-CSRF-Token": csrf1})
            self.assertEqual(ok1.status_code, 200)
            self.assertEqual((await c1.get("/api/me")).status_code, 401)
            self.assertEqual((await c1.get("/api/me", headers={"Authorization": f"Bearer {token1}"})).status_code, 401)
            self.assertEqual((await c2.get("/api/me")).status_code, 200)
            self.assertIn(uid, genie.SESSIONS)

            # Device 2 (last active session) logout cleans up in-memory chat session
            ok2 = await c2.post("/api/logout", headers={"X-CSRF-Token": csrf2})
            self.assertEqual(ok2.status_code, 200)
            self.assertEqual((await c2.get("/api/me")).status_code, 401)
            self.assertNotIn(uid, genie.SESSIONS)

    async def test_proxy_headers_and_secure_cookie_configuration(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("COOKIE_SECURE", None)
            os.environ.pop("TRUST_PROXY_HEADERS", None)
            async with self.client(base_url="http://testserver") as c:
                # Untrusted X-Forwarded-Proto must be ignored by default
                r_spoof = await c.post(
                    "/api/session/signup",
                    json={
                        "email": f"spoof-{id(self)}@twiggy.test",
                        "password": "strong-password-123",
                        "address": "MG Road",
                        "diet": "veg",
                        "allergens": [],
                        "city": "Bengaluru",
                        "budget": 500,
                    },
                    headers={"X-Forwarded-Proto": "https"},
                )
                self.assertEqual(r_spoof.status_code, 200)
                cookie_spoof = next(x for x in r_spoof.headers.get_list("set-cookie") if x.startswith("twiggy_session="))
                self.assertNotIn("Secure", cookie_spoof)

            # Explicitly enabled TRUST_PROXY_HEADERS honors rightmost proxy proto
            with patch.dict(os.environ, {"TRUST_PROXY_HEADERS": "1"}):
                async with self.client(base_url="http://testserver") as c:
                    r_proxy = await c.post(
                        "/api/session/signup",
                        json={
                            "email": f"proxy-{id(self)}@twiggy.test",
                            "password": "strong-password-123",
                            "address": "MG Road",
                            "diet": "veg",
                            "allergens": [],
                            "city": "Bengaluru",
                            "budget": 500,
                        },
                        headers={"X-Forwarded-Proto": "http, https"},
                    )
                    self.assertEqual(r_proxy.status_code, 200)
                    cookie_proxy = next(x for x in r_proxy.headers.get_list("set-cookie") if x.startswith("twiggy_session="))
                    self.assertIn("Secure", cookie_proxy)

            # Explicit COOKIE_SECURE=1 forces Secure even on HTTP
            with patch.dict(os.environ, {"COOKIE_SECURE": "1"}):
                async with self.client(base_url="http://testserver") as c:
                    r_force = await c.post(
                        "/api/session/signup",
                        json={
                            "email": f"force-{id(self)}@twiggy.test",
                            "password": "strong-password-123",
                            "address": "MG Road",
                            "diet": "veg",
                            "allergens": [],
                            "city": "Bengaluru",
                            "budget": 500,
                        },
                    )
                    self.assertEqual(r_force.status_code, 200)
                    cookie_force = next(x for x in r_force.headers.get_list("set-cookie") if x.startswith("twiggy_session="))
                    self.assertIn("Secure", cookie_force)

    async def test_csrf_origin_scheme_and_login_csrf_protection(self):
        async with self.client(base_url="http://testserver") as c:
            # Cross-origin session signup rejected
            bad_origin = await c.post(
                "/api/session/signup",
                json={
                    "email": f"lcsrf-{id(self)}@twiggy.test",
                    "password": "strong-password-123",
                    "address": "MG Road",
                    "diet": "veg",
                    "allergens": [],
                    "city": "Bengaluru",
                    "budget": 500,
                },
                headers={"Origin": "https://evil.example"},
            )
            self.assertEqual(bad_origin.status_code, 403)

            # Non-JSON Content-Type rejected on session login
            bad_ct = await c.post(
                "/api/session/login",
                content='{"email":"a@b.c","password":"password123"}',
                headers={"Content-Type": "text/plain"},
            )
            self.assertEqual(bad_ct.status_code, 400)

            r = await self.session_signup(c, f"csrf-{id(self)}@twiggy.test", budget=1000)
            csrf = r.json()["csrf_token"]
            token = c.cookies.get("twiggy_session")
            dish_id = find_dish(token, lambda u, d, rest: not core.unsafe(u, d))

            # Missing CSRF -> 403
            self.assertEqual((await c.post("/api/cart/item", json={"dish_id": dish_id, "quantity": 1})).status_code, 403)
            # Wrong CSRF -> 403
            self.assertEqual((await c.post("/api/cart/item", json={"dish_id": dish_id, "quantity": 1},
                                           headers={"X-CSRF-Token": "wrong-csrf"})).status_code, 403)
            # Null origin -> 403
            self.assertEqual((await c.post("/api/cart/item", json={"dish_id": dish_id, "quantity": 1},
                                           headers={"X-CSRF-Token": csrf, "Origin": "null"})).status_code, 403)
            # Scheme mismatch origin (https://testserver vs http://testserver) -> 403
            self.assertEqual((await c.post("/api/cart/item", json={"dish_id": dish_id, "quantity": 1},
                                           headers={"X-CSRF-Token": csrf, "Origin": "https://testserver"})).status_code, 403)
            # Valid CSRF + exact matching Origin -> 200
            ok = await c.post("/api/cart/item", json={"dish_id": dish_id, "quantity": 1},
                              headers={"X-CSRF-Token": csrf, "Origin": "http://testserver"})
            self.assertEqual(ok.status_code, 200)
            # Chat enforces CSRF for cookie sessions
            self.assertEqual((await c.post("/chat", json={"message": "hi"})).status_code, 403)

    async def test_allergens_must_be_list_of_strings(self):
        async with self.client() as c:
            r = await c.post("/api/session/signup", json={
                "email": f"alg-{id(self)}@twiggy.test",
                "password": "strong-password-123",
                "address": "MG Road",
                "diet": "veg",
                "allergens": "peanut",
                "city": "Bengaluru",
                "budget": 500,
            })
            self.assertEqual(r.status_code, 400)
            self.assertIn("allergens", r.json()["error"])

            with self.assertRaises(core.Refused):
                core.new_user("veg", allergens=[123])

    async def test_rest_and_mcp_consistency_and_no_description_leak(self):
        sample_descriptions = [r["description"] for r in core.R.values() if r.get("description")]
        self.assertTrue(sample_descriptions)
        async with self.client() as c:
            r = await self.legacy_signup(c, f"consist-{id(self)}@twiggy.test", diet="veg", allergens=["peanut"], budget=500)
            token = r.json()["token"]
            bh = {"Authorization": f"Bearer {token}"}

            rest_search = await c.get("/api/search?veg_only=true&min_spice=3&limit=15", headers=bh)
            self.assertEqual(rest_search.status_code, 200, rest_search.text)
            rest_ids = [item["dish_id"] for item in rest_search.json()["items"]]
            mcp_ids = [item["dish_id"] for item in server.search_restaurants(mcp_ctx(token), min_spice=3, veg_only=True)]
            self.assertEqual(rest_ids, mcp_ids)
            search_text = rest_search.text
            for desc in sample_descriptions:
                self.assertNotIn(desc, search_text)

            rests = await c.get("/api/restaurants", headers=bh)
            self.assertEqual(rests.status_code, 200)
            rests_text = rests.text
            for rest in rests.json()["restaurants"]:
                self.assertNotIn("description", rest)
                self.assertEqual(rest["city"], "Bengaluru")
            for desc in sample_descriptions:
                self.assertNotIn(desc, rests_text)

            rid = rests.json()["restaurants"][0]["id"]
            menu_rest = await c.get(f"/api/restaurants/{rid}/menu", headers=bh)
            self.assertEqual(menu_rest.status_code, 200)
            self.assertNotIn("description", menu_rest.json()["restaurant"])
            for desc in sample_descriptions:
                self.assertNotIn(desc, menu_rest.text)
            menu_ids = [d["dish_id"] for d in menu_rest.json()["items"]]
            mcp_menu_ids = [d["dish_id"] for d in server.get_menu(mcp_ctx(token), rid)]
            self.assertEqual(menu_ids, mcp_menu_ids)

    async def test_rest_cart_change_invalidates_mcp_preview_confirmation(self):
        async with self.client() as c:
            r = await self.legacy_signup(c, f"parity-{id(self)}@twiggy.test", diet="veg", budget=1000)
            token = r.json()["token"]
            bh = {"Authorization": f"Bearer {token}"}
            dish_id = find_dish(token, lambda u, d, rest: not core.unsafe(u, d))
            server.add_to_cart(mcp_ctx(token), dish_id, 1)
            cid = server.preview_order(mcp_ctx(token))["confirmation_id"]
            # Modify cart via REST
            updated = await c.post("/api/cart/item", json={"dish_id": dish_id, "quantity": 2}, headers=bh)
            self.assertEqual(updated.status_code, 200)
            # Confirming stale MCP preview must fail
            self.assertEqual((await c.post("/api/orders/confirm", json={"confirmation_id": cid}, headers=bh)).status_code, 400)
            with self.assertRaises(core.Refused):
                server.confirm_order(mcp_ctx(token), cid)

    async def test_guardrails_enforced_over_rest(self):
        async with self.client() as c:
            r = await self.session_signup(c, f"guard-{id(self)}@twiggy.test", diet="veg", allergens=["peanut"], budget=500)
            token = c.cookies.get("twiggy_session")
            headers = {"X-CSRF-Token": r.json()["csrf_token"]}

            peanut_dish = find_dish(token, lambda u, d, rest: "peanut" in d["allergens"])
            nonveg_dish = find_dish(token, lambda u, d, rest: d["veg_type"] == "nonveg")
            self.assertEqual((await c.post("/api/cart/item", json={"dish_id": peanut_dish, "quantity": 1}, headers=headers)).status_code, 400)
            self.assertEqual((await c.post("/api/cart/item", json={"dish_id": nonveg_dish, "quantity": 1}, headers=headers)).status_code, 400)

    async def test_order_confirmation_large_order_and_tracking(self):
        async with self.client() as c:
            r = await self.session_signup(c, f"ord-{id(self)}@twiggy.test", diet="veg", budget=400)
            token = c.cookies.get("twiggy_session")
            headers = {"X-CSRF-Token": r.json()["csrf_token"]}

            small_dish = find_dish(token, lambda u, d, rest: not core.unsafe(u, d) and 100 <= d["price"] <= 350)
            await c.post("/api/cart/item", json={"dish_id": small_dish, "quantity": 1}, headers=headers)
            prev = (await c.post("/api/orders/preview", headers=headers)).json()
            cid = prev["confirmation_id"]
            self.assertFalse(prev["large_order"])
            self.assertEqual((await c.post("/api/orders/place", json={"confirmation_id": "not-a-real-id"}, headers=headers)).status_code, 400)
            placed = await c.post("/api/orders/place", json={"confirmation_id": cid}, headers=headers)
            self.assertEqual(placed.status_code, 200)
            oid = placed.json()["order_id"]
            self.assertEqual(placed.json()["status"], "PLACED")
            # Replay rejected
            self.assertEqual((await c.post("/api/orders/confirm", json={"confirmation_id": cid}, headers=headers)).status_code, 400)

            orders = await c.get("/api/orders")
            self.assertEqual(orders.status_code, 200)
            self.assertEqual(orders.headers.get("cache-control"), "no-store")
            self.assertEqual(orders.json()["orders"][0]["order_id"], oid)
            self.assertTrue(orders.json()["orders"][0]["items"])
            self.assertTrue(orders.json()["orders"][0]["can_cancel"])
            self.assertNotIn("hash", orders.text)
            self.assertNotIn("salt", orders.text)

            cancelled = await c.post(f"/api/orders/{oid}/cancel", headers=headers)
            self.assertEqual(cancelled.status_code, 200)
            self.assertEqual(cancelled.json()["status"], "CANCELLED")

            # Large order (> 2000) requires second confirmation
            big_dish = find_dish(token, lambda u, d, rest: not core.unsafe(u, d) and d["price"] > 50)
            await c.post("/api/cart/item", json={"dish_id": big_dish, "quantity": 50}, headers=headers)
            big_prev = (await c.post("/api/orders/preview", headers=headers)).json()
            self.assertTrue(big_prev["large_order"])
            self.assertTrue(big_prev["over_budget"])
            big_cid = big_prev["confirmation_id"]
            big_conf = await c.post("/api/orders/confirm", json={"confirmation_id": big_cid}, headers=headers)
            self.assertTrue(big_conf.json()["requires_second_confirmation"])
            self.assertEqual((await c.post("/api/orders/place", json={"confirmation_id": big_cid}, headers=headers)).status_code, 400)
            big_conf2 = await c.post("/api/orders/confirm-large", json={"confirmation_id": big_cid}, headers=headers)
            self.assertFalse(big_conf2.json()["requires_second_confirmation"])
            big_placed = await c.post("/api/orders/place", json={"confirmation_id": big_cid}, headers=headers)
            self.assertEqual(big_placed.status_code, 200)

    async def test_cross_user_isolation_complete(self):
        async with self.client() as c1, self.client() as c2:
            r1 = await self.session_signup(c1, f"alice-{id(self)}@twiggy.test", diet="nonveg", city="Bengaluru", budget=500)
            r2 = await self.session_signup(c2, f"bob-{id(self)}@twiggy.test", diet="veg", allergens=["peanut"], city="Mumbai", budget=500)
            t1, h1 = c1.cookies.get("twiggy_session"), {"X-CSRF-Token": r1.json()["csrf_token"]}
            h2 = {"X-CSRF-Token": r2.json()["csrf_token"]}

            # Cart isolation
            big_dish = find_dish(t1, lambda u, d, rest: not core.unsafe(u, d) and d["price"] > 50)
            await c1.post("/api/cart/item", json={"dish_id": big_dish, "quantity": 50}, headers=h1)
            self.assertEqual((await c2.get("/api/cart")).json()["items"], [])

            # Other-city menus can be viewed but are marked and cannot be ordered from
            blr_rest_id = next(r["id"] for r in core.R.values() if r["city"] == "Bengaluru")
            other_menu = await c2.get(f"/api/restaurants/{blr_rest_id}/menu")
            self.assertEqual(other_menu.status_code, 200)
            self.assertTrue(all(not d["delivers_to_you"] for d in other_menu.json()["items"]))
            if other_menu.json()["items"]:
                blocked = await c2.post("/api/cart/item", json={"dish_id": other_menu.json()["items"][0]["dish_id"], "quantity": 1}, headers=h2)
                self.assertEqual(blocked.status_code, 400)
            self.assertEqual((await c2.get("/api/restaurants/R999/menu")).status_code, 404)

            # Search respects each user's diet/city/allergens
            bob_search = await c2.get("/api/search?limit=50")
            self.assertEqual(bob_search.status_code, 200)
            for item in bob_search.json()["items"]:
                self.assertEqual(item["veg_type"], "veg")
                self.assertNotIn("peanut", item["allergens"])
                self.assertEqual(core.R[item["restaurant_id"]]["city"], "Mumbai")

            # Cross-user confirm, confirm-large, and place rejected
            cid = (await c1.post("/api/orders/preview", headers=h1)).json()["confirmation_id"]
            self.assertEqual((await c2.post("/api/orders/confirm", json={"confirmation_id": cid}, headers=h2)).status_code, 400)
            await c1.post("/api/orders/confirm", json={"confirmation_id": cid}, headers=h1)
            self.assertEqual((await c2.post("/api/orders/confirm-large", json={"confirmation_id": cid}, headers=h2)).status_code, 400)
            await c1.post("/api/orders/confirm-large", json={"confirmation_id": cid}, headers=h1)
            self.assertEqual((await c2.post("/api/orders/place", json={"confirmation_id": cid}, headers=h2)).status_code, 400)

            oid = (await c1.post("/api/orders/place", json={"confirmation_id": cid}, headers=h1)).json()["order_id"]
            self.assertFalse(any(o["order_id"] == oid for o in (await c2.get("/api/orders")).json()["orders"]))
            self.assertEqual((await c2.get(f"/api/orders/{oid}")).status_code, 404)
            self.assertEqual((await c2.post(f"/api/orders/{oid}/cancel", headers=h2)).status_code, 404)

    async def test_static_serving_traversal_and_home_headers(self):
        with tempfile.TemporaryDirectory() as tmp:
            css_dir = os.path.join(tmp, "css")
            os.makedirs(css_dir)
            with open(os.path.join(css_dir, "ok.css"), "w", encoding="utf-8") as f:
                f.write("body { color: #fff; }")
            with patch.object(genie, "STATIC_DIR", os.path.realpath(tmp)):
                async with self.client() as c:
                    home = await c.get("/")
                    self.assertEqual(home.status_code, 200)
                    self.assertEqual(home.headers.get("x-content-type-options"), "nosniff")
                    self.assertEqual(home.headers.get("x-frame-options"), "DENY")
                    self.assertEqual(home.headers.get("referrer-policy"), "same-origin")

                    ok = await c.get("/static/css/ok.css")
                    self.assertEqual(ok.status_code, 200)
                    self.assertEqual(ok.headers.get("x-content-type-options"), "nosniff")
                    for bad_path in (
                        "/static/../core.py",
                        "/static/..%2Fcore.py",
                        "/static/..%5Ccore.py",
                        "/static/css/..\\ok.css",
                        "/static/C:/Windows/win.ini",
                        "/static/css%00.css",
                        "/static/css",
                        "/static/missing.css",
                    ):
                        self.assertEqual((await c.get(bad_path)).status_code, 404, f"Expected 404 for {bad_path}")

    async def test_frontend_assets_and_cookie_only_auth_wiring(self):
        import re
        base = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(base, "index.html"), encoding="utf-8") as f:
            html = f.read()
        refs = re.findall(r'(?:href|src)="(/static/[^"]+)"', html)
        self.assertGreaterEqual(len(refs), 10)
        async with self.client() as c:
            for ref in refs:
                r = await c.get(ref)
                self.assertEqual(r.status_code, 200, f"Missing static asset: {ref}")

        # Verify JS modules never use legacy /api/login or /api/signup or browser storage for tokens
        js_dir = os.path.join(base, "static", "js")
        for name in os.listdir(js_dir):
            if not name.endswith(".js"):
                continue
            with open(os.path.join(js_dir, name), encoding="utf-8") as f:
                src = re.sub(r"/\*.*?\*/|//.*", "", f.read(), flags=re.S)
            self.assertNotIn("localStorage", src, f"{name} must not use localStorage")
            self.assertNotIn("sessionStorage", src, f"{name} must not use sessionStorage")
            self.assertNotIn('"/api/login"', src, f"{name} must use /api/session/login")
            self.assertNotIn('"/api/signup"', src, f"{name} must use /api/session/signup")


if __name__ == "__main__":
    unittest.main()

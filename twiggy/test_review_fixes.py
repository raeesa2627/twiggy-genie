"""Tests for the review fixes: MCP contract (preview -> place), HTTP 401 on /mcp, explain_unavailable,
usual order (G2), live order events (G3), token streaming (G1), chat history trimming, preview summary,
Hinglish yes, profile editing with location-based ETA, and login lockout."""
import asyncio, json, os, socket, threading, time, unittest
from unittest.mock import patch

os.environ["DB"] = ":memory:"
os.environ["ORDER_EVENTS_INTERVAL"] = "0.1"
import socket as _s
with _s.socket() as _sock:
    _sock.bind(("127.0.0.1", 0)); os.environ["PORT"] = str(_sock.getsockname()[1])  # Genie's MCP client uses PORT
import httpx
import uvicorn
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client
import core
import genie

PORT = int(os.environ["PORT"])
BASE = f"http://127.0.0.1:{PORT}"
_server = uvicorn.Server(uvicorn.Config(genie.build_app(), host="127.0.0.1", port=PORT, log_level="warning"))
threading.Thread(target=_server.run, daemon=True).start()
for _ in range(100):
    if _server.started: break
    time.sleep(0.05)

def blr_dish(u_token, pred=lambda d: True):
    u = core.user(u_token)
    return next(d["id"] for d in core.D.values() if core.R[d["restaurant_id"]]["city"] == u["city"]
                and core.R[d["restaurant_id"]]["is_open"] and not core.unsafe(u, d) and pred(d))

async def mcp_calls(token, steps):
    out = []
    async with streamablehttp_client(BASE + "/mcp", headers={"Authorization": "Bearer " + token}) as (r, w, _):
        async with ClientSession(r, w) as s:
            await s.initialize()
            for name, args in steps:
                if callable(args): args = args(out)
                res = await s.call_tool(name, args)
                out.append(("ERR " + res.content[0].text) if res.isError else res.structuredContent)
    return out


class MCPContract(unittest.IsolatedAsyncioTestCase):
    async def test_mcp_requires_bearer_token_http_401(self):
        async with httpx.AsyncClient(base_url=BASE) as c:
            body = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
                    "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}}
            h = {"Accept": "application/json, text/event-stream"}
            r = await c.post("/mcp", json=body, headers=h)
            self.assertEqual(r.status_code, 401)
            self.assertIn("Bearer", r.headers["www-authenticate"])
            self.assertEqual((await c.post("/mcp", json=body, headers={**h, "Authorization": "Bearer nope"})).status_code, 401)
            tok = (await c.post("/api/eval/token", json={"diet": "veg", "allergens": [], "city": "Bengaluru", "budget": 500})).json()["token"]
            self.assertEqual((await c.post("/mcp", json=body, headers={**h, "Authorization": "Bearer " + tok})).status_code, 200)

    async def test_preview_then_place_with_confirmation_id(self):
        t = core.new_user("veg", [], "Bengaluru", 500)
        out = await mcp_calls(t, [("get_menu", {"restaurant_id": "R001"}), ("add_to_cart", {"dish_id": "D0001", "quantity": 1}),
                                  ("place_order", {"confirmation_id": "made-up"}), ("preview_order", {}),
                                  ("place_order", lambda o: {"confirmation_id": o[3]["confirmation_id"]}),
                                  ("place_order", lambda o: {"confirmation_id": o[3]["confirmation_id"]}),
                                  ("track_order", lambda o: {"order_id": o[4]["order_id"]})])
        menu, cart, fake, prev, placed, replay, tracked = out
        self.assertTrue(any(d["dish_id"] == "D0001" for d in menu["result"]))
        self.assertEqual(cart["total"], 343)
        self.assertIn("invalid confirmation id", fake)
        self.assertEqual(placed["status"], "PLACED")
        self.assertIn("ERR", replay)
        self.assertEqual(tracked["order_id"], placed["order_id"])

    async def test_large_order_needs_second_confirmation_over_mcp(self):
        t = core.new_user("veg", [], "Bengaluru", 500)
        out = await mcp_calls(t, [("add_to_cart", {"dish_id": "D0001", "quantity": 10}), ("preview_order", {}),
                                  ("place_order", lambda o: {"confirmation_id": o[1]["confirmation_id"]}),
                                  ("confirm_large_order", lambda o: {"confirmation_id": o[1]["confirmation_id"]}),
                                  ("place_order", lambda o: {"confirmation_id": o[1]["confirmation_id"]})])
        self.assertTrue(out[1]["large_order"])
        self.assertIn("confirm_large_order", out[2])
        self.assertEqual(out[4]["status"], "PLACED")

    async def test_other_city_menu_visible_but_not_orderable(self):
        t = core.new_user("jain", [], "Mumbai", 500)
        menu, add = await mcp_calls(t, [("get_menu", {"restaurant_id": "R001"}), ("add_to_cart", {"dish_id": "D0003", "quantity": 1})])
        self.assertTrue(all(not d["delivers_to_you"] for d in menu["result"]))
        self.assertIn("ERR", add)

    async def test_explain_unavailable_gives_real_reason(self):
        t = core.new_user("veg", ["peanut"], "Bengaluru", 500)
        peanut = next(d for d in core.D.values() if core.R[d["restaurant_id"]]["city"] == "Bengaluru" and "peanut" in d["allergens"] and d["veg_type"] == "veg")
        (ex_peanut, ex_chicken, ex_none) = await mcp_calls(t, [("explain_unavailable", {"query": peanut["name"]}),
                                                               ("explain_unavailable", {"query": "chicken"}),
                                                               ("explain_unavailable", {"query": "spice house 7"})])
        self.assertTrue(any("peanut" in b["reason"] for b in ex_peanut["blocked"]))
        self.assertTrue(any("veg diet" in b["reason"] for b in ex_chicken["blocked"]))
        self.assertFalse(ex_none["known"])
        for e in (ex_peanut, ex_chicken):
            self.assertNotIn("description", json.dumps(e))

    async def test_usual_order_memory(self):
        t = core.new_user("veg", [], "Bengaluru", 1000)
        self.assertEqual((await mcp_calls(t, [("get_usual_order", {})]))[0], {"result": None})
        for _ in range(2):
            core.set_item(t, "D0001", 2)
            core.place(t, core.preview(t)["confirmation_id"])
        u = (await mcp_calls(t, [("get_usual_order", {})]))[0]
        u = u.get("result", u)
        self.assertEqual(u["restaurant_id"], "R001")
        self.assertEqual(u["times_ordered"], 2)
        self.assertEqual(u["items"][0]["dish_id"], "D0001")
        self.assertEqual(u["items"][0]["usual_qty"], 2)
        self.assertIn("Usual order: 2 x Mysore Masala Dosa", genie.profile_context(t))
        # A usual dish that the profile now forbids is not suggested.
        core.update_profile(t, allergens=[a for a in core.D["D0001"]["allergens"]] or None, diet="jain")
        self.assertIsNone(core.usual(t))


class LiveOrderEvents(unittest.IsolatedAsyncioTestCase):
    async def test_status_changes_are_pushed_over_sse(self):
        async with httpx.AsyncClient(base_url=BASE, headers={"Origin": BASE}) as c:
            r = await c.post("/api/session/signup", json={"email": f"sse-{time.time()}@t.test", "password": "pass-word-123",
                                                          "address": "MG Road", "diet": "veg", "allergens": [], "city": "Bengaluru", "budget": 500})
            token = c.cookies.get("twiggy_session")
            core.set_item(token, "D0001", 1)
            oid = core.place(token, core.preview(token)["confirmation_id"])["order_id"]
            seen = []
            with patch.object(core, "STEP", 0.2):
                async with c.stream("GET", f"/api/orders/{oid}/events") as s:
                    self.assertEqual(s.status_code, 200)
                    self.assertTrue(s.headers["content-type"].startswith("text/event-stream"))
                    async for line in s.aiter_lines():
                        if line.startswith("data:"): seen.append(json.loads(line[5:])["status"])
            self.assertEqual(seen, core.STATES)
            self.assertEqual((await c.get("/api/orders/nope/events")).status_code, 404)


def sse(*chunks):
    return "".join("data: " + json.dumps(ch) + "\r\n\r\n" for ch in chunks)

class TokenStreaming(unittest.IsolatedAsyncioTestCase):
    async def test_stream_parses_text_deltas_and_function_calls(self):
        body = sse({"candidates": [{"content": {"role": "model", "parts": [{"text": "Looking "}]}}]},
                   {"candidates": [{"content": {"role": "model", "parts": [{"text": "for dosa", "thoughtSignature": "sig1"}]}}]},
                   {"candidates": [{"content": {"role": "model", "parts": [{"functionCall": {"name": "view_cart", "args": {}}, "thoughtSignature": "sig2"}]}}],
                    "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 3}})
        transport = httpx.MockTransport(lambda req: httpx.Response(200, text=body, headers={"content-type": "text/event-stream"}))
        before = dict(genie.USAGE)
        with patch.object(genie, "HTTP_TRANSPORT", transport), patch.dict(os.environ, {"GEMINI_API_KEY": "x"}):
            events = [e async for e in genie.llm_stream([], [], "sys")]
        self.assertEqual([v for k, v in events if k == "delta"], ["Looking ", "for dosa"])
        content = events[-1][1]
        self.assertEqual(content["parts"][0], {"text": "Looking for dosa", "thoughtSignature": "sig1"})
        self.assertEqual(content["parts"][1]["functionCall"]["name"], "view_cart")
        self.assertEqual(content["parts"][1]["thoughtSignature"], "sig2")
        self.assertEqual(genie.USAGE["in"] - before["in"], 10)

    async def test_stream_falls_back_to_generate_content(self):
        def handler(req):
            if "streamGenerateContent" in str(req.url): return httpx.Response(500, text="boom")
            return httpx.Response(200, json={"candidates": [{"content": {"role": "model", "parts": [{"text": "hi"}]}}]})
        with patch.object(genie, "HTTP_TRANSPORT", httpx.MockTransport(handler)), patch.dict(os.environ, {"GEMINI_API_KEY": "x"}):
            events = [e async for e in genie.llm_stream([], [], "sys")]
        self.assertEqual(events, [("content", {"role": "model", "parts": [{"text": "hi"}]})])


def fake_gemini_rules(history):
    """What Gemini enforces: start with a user text turn; a functionResponse must follow a functionCall."""
    first = history[0]
    assert first["role"] == "user" and any("text" in p for p in first["parts"]), "history must start with user text"
    for a, b in zip(history, history[1:]):
        if any("functionResponse" in p for p in b["parts"]):
            assert any("functionCall" in p for p in a["parts"]), "functionResponse without functionCall"

class AgentConversation(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        genie.SESSIONS.clear()

    def script(self, dish="D0003"):
        async def fake_llm(history, tools, system=None):
            fake_gemini_rules(history)
            last = history[-1]["parts"][0]
            if "functionResponse" in last:
                name = last["functionResponse"]["name"]
                nxt = {"search_restaurants": ("add_to_cart", {"dish_id": dish, "quantity": 2}), "add_to_cart": ("preview_order", {})}.get(name)
                if nxt: return {"role": "model", "parts": [{"functionCall": {"name": nxt[0], "args": nxt[1]}}]}
                return {"role": "model", "parts": [{"text": "Here is your cart."}]}
            return {"role": "model", "parts": [{"functionCall": {"name": "search_restaurants", "args": {"query": "upma"}}}]}
        return fake_llm

    async def turn(self, token, text):
        return [e async for e in genie.agent(token, text)]

    async def test_long_conversation_does_not_break_history(self):
        t = core.new_user("veg", [], "Bengaluru", 1000)
        with patch.object(genie, "STREAM_REPLIES", False), patch.object(genie, "llm", side_effect=self.script()):
            for i in range(10):
                events = await self.turn(t, f"upma please, turn {i}")
                self.assertTrue(any("reply" in e for e in events))
                h = genie.SESSIONS[core.key(t)]["history"]
                self.assertLessEqual(len(h), genie.HISTORY_LIMIT)
                fake_gemini_rules(h)

    async def test_preview_summary_matches_cart_and_hinglish_yes_places_it(self):
        t = core.new_user("veg", [], "Bengaluru", 1000)
        with patch.object(genie, "STREAM_REPLIES", False), patch.object(genie, "llm", side_effect=self.script()):
            events = await self.turn(t, "upma")
        summary = [e for e in events if "preview" in e]
        self.assertEqual(len(summary), 1)
        self.assertIn("2 x " + core.D["D0003"]["name"], summary[0]["reply"])
        self.assertIn(f"Total ₹{2 * core.D['D0003']['price']}", summary[0]["reply"])
        done = await self.turn(t, "Haan!")
        placed = [e for e in done if e.get("tool") == "place_order"]
        self.assertEqual(placed[0]["result"]["status"], "PLACED")
        self.assertEqual(placed[0]["result"]["total"], 2 * core.D["D0003"]["price"])

    async def test_streaming_deltas_reach_the_chat(self):
        t = core.new_user("veg", [], "Bengaluru", 1000)
        async def fake_stream(history, tools, system=None):
            yield ("delta", "What would ")
            yield ("delta", "you like?")
            yield ("content", {"role": "model", "parts": [{"text": "What would you like?"}]})
        with patch.object(genie, "STREAM_REPLIES", True), patch.object(genie, "llm_stream", fake_stream):
            events = await self.turn(t, "something nice")
        self.assertEqual([e["delta"] for e in events if "delta" in e], ["What would ", "you like?"])
        self.assertIn({"reply": "What would you like?"}, events)

    def test_trim_history_starts_at_user_text(self):
        call = {"role": "model", "parts": [{"functionCall": {"name": "x", "args": {}}}]}
        resp = {"role": "user", "parts": [{"functionResponse": {"name": "x", "response": {}}}]}
        h = [{"role": "user", "parts": [{"text": "hi"}]}, call, resp, {"role": "model", "parts": [{"text": "ok"}]}] * 8
        out = genie.trim_history(h, 10)
        self.assertLessEqual(len(out), 10)
        self.assertEqual(out[0]["parts"][0], {"text": "hi"})

    def test_yes_words(self):
        for w in ["yes", "Yes!", "haan", "Haan ji", "go ahead", "confirm"]: self.assertTrue(genie.is_yes(w), w)
        for w in ["yes but make it two", "no", "ok", "swap it"]: self.assertFalse(genie.is_yes(w), w)


class ProfileAndAuth(unittest.TestCase):
    def test_profile_update_cleans_cart_and_moves_eta(self):
        t = core.new_user("nonveg", [], "Bengaluru", 500)
        nonveg = blr_dish(t, lambda d: d["veg_type"] == "nonveg")
        core.set_item(t, nonveg, 1)
        eta_centre = core.menu(t, "R001")[0]["eta_minutes"]
        r = core.R["R001"]
        out = core.update_profile(t, diet="veg", address="Near Chaat Hub", lat=r["lat"], lng=r["lng"], budget=700)
        self.assertEqual(out["cart"]["items"], [])
        self.assertEqual(out["removed_from_cart"], [core.D[nonveg]["name"]])
        self.assertEqual((out["diet"], out["budget"], out["address"], out["location_set"]), ("veg", 700, "Near Chaat Hub", True))
        self.assertEqual(core.menu(t, "R001")[0]["eta_minutes"], core.D[core.menu(t, "R001")[0]["dish_id"]]["prep_minutes"])
        self.assertLessEqual(core.menu(t, "R001")[0]["eta_minutes"], eta_centre)
        with self.assertRaisesRegex(core.Refused, "not in Bengaluru"):
            core.update_profile(t, lat=19.07, lng=72.87)  # Mumbai
        with self.assertRaises(core.Refused): core.update_profile(t, diet="vegan")
        with self.assertRaises(core.Refused): core.update_profile(t, budget=-5)

    def test_login_lockout_after_five_wrong_passwords(self):
        core.signup("lock@t.test", "right-pass-1", "addr", "veg")
        for _ in range(core.MAX_FAILED_LOGINS):
            with self.assertRaisesRegex(core.Refused, "wrong email or password"): core.login("lock@t.test", "bad")
        with self.assertRaisesRegex(core.Refused, "too many"): core.login("lock@t.test", "right-pass-1")
        with patch("core.time.time", return_value=time.time() + core.LOCK_SECONDS + 1):
            self.assertTrue(core.login("lock@t.test", "right-pass-1"))

    def test_patch_me_over_http_needs_csrf(self):
        async def go():
            async with httpx.AsyncClient(base_url=BASE, headers={"Origin": BASE}) as c:
                r = await c.post("/api/session/signup", json={"email": f"p-{time.time()}@t.test", "password": "pass-word-123",
                                                              "address": "Old", "diet": "veg", "allergens": [], "city": "Pune", "budget": 400})
                csrf = r.json()["csrf_token"]
                self.assertEqual((await c.patch("/api/me", json={"address": "New"})).status_code, 403)
                ok = await c.patch("/api/me", json={"address": "New", "allergens": ["soy"]}, headers={"X-CSRF-Token": csrf})
                self.assertEqual(ok.status_code, 200, ok.text)
                self.assertEqual((ok.json()["address"], ok.json()["allergens"]), ("New", ["soy"]))
                self.assertEqual((await c.patch("/api/me", json={"city": "Delhi"}, headers={"X-CSRF-Token": csrf})).status_code, 400)
                self.assertEqual((await c.get("/api/usual")).json(), {"usual": None})
        asyncio.run(go())


class GoogleSignupAndPrompt(unittest.TestCase):
    def test_bad_profile_keeps_google_signup_alive(self):
        nonce = genie.save_google_pending("g-sub-1", "g1@t.test")
        async def go():
            async with httpx.AsyncClient(base_url=BASE, headers={"Origin": BASE}, cookies={"twiggy_google_pending": nonce}) as c:
                bad = await c.post("/api/auth/google/complete", json={"address": "MG Road", "diet": "vegan", "city": "Pune", "budget": 400})
                self.assertEqual(bad.status_code, 400, bad.text)
                ok = await c.post("/api/auth/google/complete", json={"address": "MG Road", "diet": "veg", "city": "Pune", "budget": 400})
                self.assertEqual(ok.status_code, 200, ok.text)
                self.assertEqual(ok.json()["email"], "g1@t.test")
                again = await c.post("/api/auth/google/complete", json={"address": "MG Road", "diet": "veg", "city": "Pune", "budget": 400})
                self.assertEqual(again.status_code, 401)  # pending used up after success
        asyncio.run(go())
        self.assertIsNotNone(core.google_account("g-sub-1"))

    def test_prompt_defaults_to_english(self):
        self.assertIn("Reply in English by default", genie.SYSTEM)


if __name__ == "__main__":
    unittest.main()

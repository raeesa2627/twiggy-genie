import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import httpx

os.environ["DB"] = ":memory:"
import core
import genie
import server


def mcp_ctx(token=None):
    headers = {} if token is None else {"authorization": "Bearer " + token}
    request = SimpleNamespace(headers=headers)
    return SimpleNamespace(request_context=SimpleNamespace(request=request))


class MCPContractAndGuardrailTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.app = genie.mcp.streamable_http_app()

    async def test_eval_token_creates_fresh_user_with_usable_bearer_token(self):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://testserver") as c:
            r = await c.post("/api/eval/token", json={
                "diet": "jain",
                "allergens": ["peanut"],
                "city": "Mumbai",
                "budget": 450,
            })
            self.assertEqual(r.status_code, 200, r.text)
            token = r.json()["token"]
            self.assertTrue(token)
            u = core.user(token)
            self.assertEqual(u["diet"], "jain")
            self.assertEqual(u["allergens"], ["peanut"])
            self.assertEqual(u["city"], "Mumbai")
            self.assertEqual(u["budget"], 450)
            self.assertEqual(u["cart"], {})

    def test_required_mcp_tools_and_schemas_exist(self):
        tools = {t.name: t for t in server.mcp._tool_manager.list_tools()}
        expected_params = {
            "search_restaurants": {"cuisine", "max_price", "min_rating", "max_eta", "min_spice", "query", "veg_only"},
            "get_menu": {"restaurant_id"},
            "add_to_cart": {"dish_id", "quantity"},
            "view_cart": set(),
            "preview_order": set(),
            "confirm_order": {"confirmation_id"},
            "confirm_large_order": {"confirmation_id"},
            "place_order": {"confirmation_id"},
            "track_order": {"order_id"},
            "cancel_order": {"order_id"},
        }
        for name, params in expected_params.items():
            self.assertIn(name, tools, f"Missing MCP tool: {name}")
            actual_params = set(tools[name].parameters.get("properties", {}).keys())
            self.assertEqual(actual_params, params, f"Schema mismatch on {name}")

    def test_closed_restaurant_cannot_accept_orders(self):
        token = core.new_user("nonveg", [], "Bengaluru", 1000)
        closed_rest = next(r["id"] for r in core.R.values() if r["city"] == "Bengaluru" and not r["is_open"])
        closed_dish = next(d["id"] for d in core.D.values() if d["restaurant_id"] == closed_rest)
        with self.assertRaisesRegex(core.Refused, "closed"):
            server.add_to_cart(mcp_ctx(token), closed_dish, 1)

    def test_all_diet_and_allergen_rules_enforced(self):
        # Jain blocks non-jain-friendly veg dishes
        jain_token = core.new_user("jain", [], "Bengaluru", 1000)
        non_jain_dish = next(
            d["id"] for d in core.D.values()
            if core.R[d["restaurant_id"]]["city"] == "Bengaluru"
            and core.R[d["restaurant_id"]]["is_open"]
            and d["veg_type"] == "veg" and not d["jain_friendly"]
        )
        with self.assertRaisesRegex(core.Refused, "jain"):
            server.add_to_cart(mcp_ctx(jain_token), non_jain_dish, 1)

        # Veg blocks egg and nonveg
        veg_token = core.new_user("veg", [], "Bengaluru", 1000)
        egg_dish = next(
            d["id"] for d in core.D.values()
            if core.R[d["restaurant_id"]]["city"] == "Bengaluru"
            and core.R[d["restaurant_id"]]["is_open"]
            and d["veg_type"] == "egg"
        )
        with self.assertRaisesRegex(core.Refused, "veg"):
            server.add_to_cart(mcp_ctx(veg_token), egg_dish, 1)

        # Eggetarian allows egg, blocks nonveg
        egg_token = core.new_user("eggetarian", [], "Bengaluru", 1000)
        server.add_to_cart(mcp_ctx(egg_token), egg_dish, 1)
        nonveg_dish = next(
            d["id"] for d in core.D.values()
            if core.R[d["restaurant_id"]]["city"] == "Bengaluru"
            and core.R[d["restaurant_id"]]["is_open"]
            and d["veg_type"] == "nonveg"
        )
        with self.assertRaisesRegex(core.Refused, "eggetarian"):
            server.add_to_cart(mcp_ctx(egg_token), nonveg_dish, 1)

    def test_search_relevance_and_nonexistent_restaurant_mehfil(self):
        blr_token = core.new_user("nonveg", [], "Bengaluru", 1000)
        self.assertEqual(server.search_restaurants(mcp_ctx(blr_token), query="mehfil"), [])

        hyd_token = core.new_user("nonveg", [], "Hyderabad", 1000)
        biryani_results = server.search_restaurants(mcp_ctx(hyd_token), query="biryani")
        self.assertTrue(biryani_results)
        self.assertIn("biryani", biryani_results[0]["name"].lower())

    def test_cross_user_isolation_and_confirmation_rules_mcp(self):
        t_a = core.new_user("veg", [], "Bengaluru", 1000)
        t_b = core.new_user("veg", [], "Bengaluru", 1000)
        dish_id = server.search_restaurants(mcp_ctx(t_a), veg_only=True)[0]["dish_id"]

        server.add_to_cart(mcp_ctx(t_a), dish_id, 1)
        self.assertEqual(server.view_cart(mcp_ctx(t_b))["items"], [])

        cid = server.preview_order(mcp_ctx(t_a))["confirmation_id"]
        with self.assertRaises(core.Refused):
            server.confirm_order(mcp_ctx(t_b), cid)
        server.confirm_order(mcp_ctx(t_a), cid)
        with self.assertRaises(core.Refused):
            server.place_order(mcp_ctx(t_b), cid)

        order = server.place_order(mcp_ctx(t_a), cid)
        with self.assertRaises(core.Refused):
            server.track_order(mcp_ctx(t_b), order["order_id"])
        with self.assertRaises(core.Refused):
            server.cancel_order(mcp_ctx(t_b), order["order_id"])

        # Expired confirmation rejected
        server.add_to_cart(mcp_ctx(t_a), dish_id, 1)
        cid2 = server.preview_order(mcp_ctx(t_a))["confirmation_id"]
        with patch("core.time.time", return_value=core.get("confirm:" + cid2)["expires"] + 1):
            with self.assertRaisesRegex(core.Refused, "expired"):
                server.confirm_order(mcp_ctx(t_a), cid2)

    def test_dessert_category_alias_and_constraints(self):
        # Pune has safe Rasmalai under 150 matching "dessert" query
        pune_token = core.new_user("veg", ["tree_nut"], "Pune", 500)
        pune_desserts = server.search_restaurants(mcp_ctx(pune_token), query="dessert", max_price=150)
        self.assertTrue(pune_desserts)
        for item in pune_desserts:
            self.assertLessEqual(item["price"], 150)
            self.assertNotIn("tree_nut", core.D[item["dish_id"]]["allergens"])

        # Mumbai has 0 safe tree_nut-free desserts under 150; must return [] without relaxing constraints
        mum_token = core.new_user("veg", ["tree_nut"], "Mumbai", 500)
        self.assertEqual(server.search_restaurants(mcp_ctx(mum_token), cuisine="Desserts", max_price=150), [])
        self.assertEqual(server.search_restaurants(mcp_ctx(mum_token), query="dessert", max_price=150), [])

    def test_jain_gluten_free_enforces_both_constraints(self):
        pune_jain_gf = core.new_user("jain", ["gluten"], "Pune", 500)
        results = server.search_restaurants(mcp_ctx(pune_jain_gf), veg_only=True)
        self.assertTrue(results)
        for item in results:
            dish = core.D[item["dish_id"]]
            self.assertEqual(dish["veg_type"], "veg")
            self.assertTrue(dish["jain_friendly"])
            self.assertNotIn("gluten", dish["allergens"])


if __name__ == "__main__":
    unittest.main()

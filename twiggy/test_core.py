import os, unittest
os.environ["DB"] = ":memory:"
import core

class Guardrails(unittest.TestCase):
    def setUp(self):
        self.t = core.new_user("veg", ["peanut"], "Bengaluru", 500)

    def dish(self, test):
        u = core.user(self.t)
        return next(i for i, d in core.D.items()
                    if core.R[d["restaurant_id"]]["city"] == u["city"]
                    and core.R[d["restaurant_id"]]["is_open"] and test(u, d))

    def test_allergen_blocked(self):
        i = self.dish(lambda u, d: "peanut" in d["allergens"])
        with self.assertRaises(core.Refused):
            core.set_item(self.t, i, 1)

    def test_diet_blocked(self):
        i = self.dish(lambda u, d: d["veg_type"] == "nonveg")
        with self.assertRaises(core.Refused):
            core.set_item(self.t, i, 1)

    def test_changed_cart_needs_new_preview(self):
        i = self.dish(lambda u, d: not core.unsafe(u, d))
        core.set_item(self.t, i, 1)
        cid = core.preview(self.t)["confirmation_id"]
        core.set_item(self.t, i, 2)
        with self.assertRaises(core.Refused):
            core.place(self.t, cid)

    def test_large_order_needs_second_yes(self):
        i = self.dish(lambda u, d: not core.unsafe(u, d) and d["price"] > 50)
        core.set_item(self.t, i, 50)
        cid = core.preview(self.t)["confirmation_id"]
        with self.assertRaises(core.Refused):
            core.place(self.t, cid)
        self.assertEqual(core.place(self.t, cid, True)["status"], "PLACED")

    def test_other_user_cannot_use_confirmation(self):
        i = self.dish(lambda u, d: not core.unsafe(u, d))
        core.set_item(self.t, i, 1)
        cid = core.preview(self.t)["confirmation_id"]
        with self.assertRaises(core.Refused):
            core.place(core.new_user("veg"), cid)

if __name__ == "__main__":
    unittest.main()
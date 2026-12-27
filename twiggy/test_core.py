import os, threading, unittest
from unittest.mock import patch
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
        with self.assertRaises(core.Refused): core.confirm(self.t, cid)

    def test_large_order_needs_second_yes(self):
        i = self.dish(lambda u, d: not core.unsafe(u, d) and d["price"] > 50)
        core.set_item(self.t, i, 50)
        cid = core.preview(self.t)["confirmation_id"]
        core.confirm(self.t, cid)
        with self.assertRaises(core.Refused): core.place(self.t, cid)
        core.confirm_large(self.t, cid)
        self.assertEqual(core.place(self.t, cid)["status"], "PLACED")

    def test_other_user_cannot_use_confirmation(self):
        i = self.dish(lambda u, d: not core.unsafe(u, d))
        core.set_item(self.t, i, 1)
        cid = core.preview(self.t)["confirmation_id"]
        with self.assertRaises(core.Refused):
            core.confirm(core.new_user("veg"), cid)

    def ready_order(self, price_over=0):
        i = self.dish(lambda u, d: not core.unsafe(u, d) and d["price"] > price_over)
        core.set_item(self.t, i, 50 if price_over else 1)
        return core.preview(self.t)["confirmation_id"]

    def test_valid_confirmation_places_order(self):
        cid = self.ready_order()
        self.assertEqual(core.confirm(self.t, cid)["status"], "confirmed")
        self.assertEqual(core.place(self.t, cid)["status"], "PLACED")

    def test_preview_id_alone_places_small_order(self):
        # Contract: place_order works with the confirmation id from preview_order (single use).
        cid = self.ready_order()
        self.assertEqual(core.place(self.t, cid)["status"], "PLACED")
        with self.assertRaises(core.Refused): core.place(self.t, cid)

    def test_missing_confirmation_rejected(self):
        self.ready_order()
        for bad in ("", "made-up-id", None):
            with self.assertRaises((core.Refused, TypeError)): core.place(self.t, bad)

    def test_expired_confirmation_rejected(self):
        cid = self.ready_order()
        with patch("core.time.time", return_value=core.get("confirm:" + cid)["expires"] + 1):
            with self.assertRaisesRegex(core.Refused, "expired"):
                core.confirm(self.t, cid)

    def test_replayed_confirmation_rejected(self):
        cid = self.ready_order()
        core.confirm(self.t, cid)
        core.place(self.t, cid)
        with self.assertRaises(core.Refused): core.confirm(self.t, cid)

    def test_cross_user_confirmation_rejected(self):
        cid = self.ready_order()
        with self.assertRaises(core.Refused): core.confirm(core.new_user("veg"), cid)

    def test_large_order_requires_second_confirmation(self):
        cid = self.ready_order(price_over=50)
        self.assertTrue(core.get("confirm:" + cid))
        self.assertTrue(core.confirm(self.t, cid)["requires_second_confirmation"])
        with self.assertRaises(core.Refused): core.place(self.t, cid)
        core.confirm_large(self.t, cid)
        self.assertEqual(core.place(self.t, cid)["status"], "PLACED")

    def test_second_confirmation_not_accepted_for_small_order(self):
        cid = self.ready_order()
        with self.assertRaises(core.Refused): core.confirm_large(self.t, cid)

    def test_concurrent_placement_consumes_confirmation_once(self):
        cid = self.ready_order()
        core.confirm(self.t, cid)
        results = []
        def place_once():
            try: results.append(core.place(self.t, cid)["status"])
            except core.Refused: results.append("rejected")
        workers = [threading.Thread(target=place_once) for _ in range(2)]
        for worker in workers: worker.start()
        for worker in workers: worker.join()
        self.assertCountEqual(results, ["PLACED", "rejected"])

    def test_cart_update_and_placement_are_serialized(self):
        dish_id = self.dish(lambda u, d: not core.unsafe(u, d))
        core.set_item(self.t, dish_id, 1)
        cid = core.preview(self.t)["confirmation_id"]
        core.confirm(self.t, cid)
        check_entered = threading.Event()
        allow_check_to_finish = threading.Event()
        placement_started = threading.Event()
        placement_done = threading.Event()
        outcome = []
        original_check = core.check
        def pause_cart_update(user, item_id, quantity):
            if item_id == dish_id and quantity == 2:
                check_entered.set()
                if not allow_check_to_finish.wait(2): raise AssertionError("test gate timed out")
            return original_check(user, item_id, quantity)
        def update_cart():
            core.set_item(self.t, dish_id, 2)
        def place_order():
            placement_started.set()
            try: outcome.append(core.place(self.t, cid)["status"])
            except core.Refused: outcome.append("rejected")
            finally: placement_done.set()
        with patch.object(core, "check", side_effect=pause_cart_update):
            updater = threading.Thread(target=update_cart)
            updater.start()
            self.assertTrue(check_entered.wait(2))
            placer = threading.Thread(target=place_order)
            placer.start()
            self.assertTrue(placement_started.wait(2))
            self.assertFalse(placement_done.wait(0.1))
            allow_check_to_finish.set()
            updater.join(2)
            placer.join(2)
        self.assertFalse(updater.is_alive())
        self.assertFalse(placer.is_alive())
        self.assertEqual(outcome, ["rejected"])
        self.assertEqual(core.cart(core.user(self.t))["items"][0]["qty"], 2)

    def test_failed_order_creation_rolls_back_confirmation_and_cart(self):
        cid = self.ready_order()
        core.confirm(self.t, cid)
        with patch.object(core, "_insert_order", side_effect=RuntimeError("injected failure")):
            with self.assertRaisesRegex(RuntimeError, "injected failure"):
                core.place(self.t, cid)
        self.assertEqual(core.get("confirm:" + cid)["state"], "confirmed")
        self.assertTrue(core.cart(core.user(self.t))["items"])
        self.assertEqual(core.place(self.t, cid)["status"], "PLACED")

    def test_failure_after_order_and_confirmation_writes_rolls_back_everything(self):
        cid = self.ready_order()
        core.confirm(self.t, cid)
        original_cart = core.user(self.t)["cart"].copy()
        order_ids = []
        original_insert = core._insert_order
        def insert_then_record(order_id, record):
            original_insert(order_id, record)
            order_ids.append(order_id)
        with patch.object(core, "_insert_order", side_effect=insert_then_record), \
             patch.object(core, "_before_order_commit", side_effect=RuntimeError("injected pre-commit failure")):
            with self.assertRaisesRegex(RuntimeError, "injected pre-commit failure"):
                core.place(self.t, cid)
        self.assertEqual(len(order_ids), 1)
        self.assertIsNone(core.get("order:" + order_ids[0]))
        self.assertEqual(core.get("confirm:" + cid)["state"], "confirmed")
        self.assertEqual(core.user(self.t)["cart"], original_cart)

if __name__ == "__main__":
    unittest.main()

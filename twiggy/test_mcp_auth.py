import os
import unittest
from types import SimpleNamespace

os.environ["DB"] = ":memory:"
import core
import server


def context(token=None):
    headers = {} if token is None else {"authorization": "Bearer " + token}
    request = SimpleNamespace(headers=headers)
    return SimpleNamespace(request_context=SimpleNamespace(request=request))


class MCPConfirmationAuthentication(unittest.TestCase):
    def setUp(self):
        self.token = core.new_user("veg")
        dish_id = next(item_id for item_id, dish in core.D.items()
                       if dish["veg_type"] == "veg"
                       and core.R[dish["restaurant_id"]]["city"] == "Bengaluru"
                       and core.R[dish["restaurant_id"]]["is_open"])
        core.set_item(self.token, dish_id, 1)
        self.confirmation_id = core.preview(self.token)["confirmation_id"]

    def test_missing_bearer_token_is_rejected(self):
        with self.assertRaises(core.Refused):
            server.confirm_order(context(), self.confirmation_id)

    def test_invalid_bearer_token_is_rejected(self):
        with self.assertRaises(core.Refused):
            server.confirm_order(context("invalid-token"), self.confirmation_id)

    def test_valid_bearer_token_can_confirm(self):
        result = server.confirm_order(context(self.token), self.confirmation_id)
        self.assertEqual(result["status"], "confirmed")

    def test_cross_user_confirmation_is_rejected_through_mcp_tool(self):
        other_token = core.new_user("veg")
        with self.assertRaises(core.Refused):
            server.confirm_order(context(other_token), self.confirmation_id)


if __name__ == "__main__":
    unittest.main()

import os
from typing import TypedDict
from mcp.server.fastmcp import FastMCP, Context
from starlette.responses import JSONResponse
import core

class Dish(TypedDict):
    dish_id: str; name: str; price: int; spice_level: int; veg_type: str; allergens: list[str]; rating: float
    restaurant_id: str; restaurant: str; restaurant_open: bool; delivers_to_you: bool; eta_minutes: int
class Line(Dish): qty: int
class Cart(TypedDict):
    items: list[Line]; total: int
class Preview(Cart):
    confirmation_id: str; over_budget: bool; large_order: bool
class Confirmation(TypedDict):
    confirmation_id: str; status: str; requires_second_confirmation: bool
class Order(TypedDict):
    order_id: str; status: str; total: int
class Blocked(TypedDict):
    name: str; restaurant: str; city: str; reason: str
class Explanation(TypedDict):
    query: str; available_count: int; blocked: list[Blocked]; known: bool
class UsualItem(Dish):
    usual_qty: int
class Usual(TypedDict):
    restaurant_id: str; restaurant: str; times_ordered: int; items: list[UsualItem]

mcp = FastMCP("twiggy", host="0.0.0.0", port=int(os.getenv("PORT", 8000)), stateless_http=True)

def tok(ctx: Context) -> str:
    return ctx.request_context.request.headers.get("authorization", "").removeprefix("Bearer ")

@mcp.tool()
def search_restaurants(ctx: Context, cuisine: str | None = None, max_price: int | None = None, min_rating: float = 0,
                       max_eta: int | None = None, min_spice: int = 1, query: str = "", veg_only: bool = False) -> list[Dish]:
    """Find safe dishes from open restaurants. query matches a dish or restaurant name. Filtered by the user's diet and allergens."""
    return core.search(tok(ctx), cuisine, max_price, min_rating, max_eta, min_spice, query, veg_only)
@mcp.tool()
def get_menu(ctx: Context, restaurant_id: str) -> list[Dish]:
    """Dishes of one restaurant that are safe for this user's diet and allergens.
    restaurant_open=false means it cannot take orders now; add_to_cart only accepts dishes from the user's city."""
    return core.menu(tok(ctx), restaurant_id)
@mcp.tool()
def add_to_cart(ctx: Context, dish_id: str, quantity: int = 1) -> Cart:
    """Set a dish's quantity; 0 removes it."""
    return core.set_item(tok(ctx), dish_id, quantity)
@mcp.tool()
def view_cart(ctx: Context) -> Cart:
    """Current cart."""
    return core.cart(core.user(tok(ctx)))
@mcp.tool()
def preview_order(ctx: Context) -> Preview:
    """Freeze the cart and get a confirmation_id (single use, 5 minutes). Show the items and total to the user
    and wait for an explicit yes before place_order. large_order=true (total above ₹2000) means ask the user again
    and call confirm_large_order before place_order."""
    return core.preview(tok(ctx))
@mcp.tool()
def confirm_order(ctx: Context, confirmation_id: str) -> Confirmation:
    """Optional: record the user's first yes for this preview. Not required for orders up to ₹2000."""
    return core.confirm(tok(ctx), confirmation_id)
@mcp.tool()
def confirm_large_order(ctx: Context, confirmation_id: str) -> Confirmation:
    """Required for orders above ₹2000: call only after the user said yes a second time to the large total."""
    return core.confirm_large(tok(ctx), confirmation_id)
@mcp.tool()
def place_order(ctx: Context, confirmation_id: str) -> Order:
    """Place the order previewed by preview_order. Needs its unexpired confirmation_id, the user's explicit yes,
    and, above ₹2000, confirm_large_order first. Fails if the cart changed since the preview."""
    return core.place(tok(ctx), confirmation_id)
@mcp.tool()
def explain_unavailable(ctx: Context, query: str, max_price: int | None = None) -> Explanation:
    """Why a dish or restaurant the user named is not offered: allergen, diet, closed, other city or over the price limit.
    Call it when search_restaurants returns nothing for a named dish, so you can tell the user the real reason."""
    return core.explain(tok(ctx), query, max_price)
@mcp.tool()
def get_usual_order(ctx: Context) -> Usual | None:
    """The user's usual order (most frequent past restaurant and dishes that are still safe), or null if none."""
    return core.usual(tok(ctx))
@mcp.tool()
def track_order(ctx: Context, order_id: str) -> Order:
    """Order status."""
    return core.track(tok(ctx), order_id)
@mcp.tool()
def cancel_order(ctx: Context, order_id: str) -> Order:
    """Cancel before preparation starts."""
    return core.cancel(tok(ctx), order_id)

@mcp.custom_route("/api/eval/token", methods=["POST"])
async def eval_token(req):
    try:
        b = await req.json()
        if not isinstance(b, dict): raise ValueError("expected a JSON object")
        return JSONResponse({"token": core.new_user(b["diet"], b.get("allergens", []), b.get("city", "Bengaluru"),
                                                    b.get("budget", 500), lat=b.get("lat"), lng=b.get("lng"))})
    except (KeyError, ValueError, TypeError) as e:
        return JSONResponse({"error": str(e)}, 400)

if __name__ == "__main__":
    import sys

    # Ensure genie.py uses this exact FastMCP instance.
    sys.modules["server"] = sys.modules[__name__]

    import genie  # Register homepage, static, API and OAuth routes

    mcp.run(transport="streamable-http")

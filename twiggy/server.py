import os
from typing import TypedDict
from mcp.server.fastmcp import FastMCP, Context
from starlette.responses import JSONResponse
import core

class Dish(TypedDict):
    dish_id: str; name: str; price: int; spice_level: int; restaurant_id: str; restaurant: str; eta_minutes: int
class Line(Dish): qty: int
class Cart(TypedDict):
    items: list[Line]; total: int
class Preview(Cart):
    confirmation_id: str; over_budget: bool; large_order: bool
class Confirmation(TypedDict):
    confirmation_id: str; status: str; requires_second_confirmation: bool
class Order(TypedDict):
    order_id: str; status: str; total: int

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
    """Safe dishes of one restaurant."""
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
    """Show this to the user and wait for a yes before place_order."""
    return core.preview(tok(ctx))
@mcp.tool()
def confirm_order(ctx: Context, confirmation_id: str) -> Confirmation:
    """Record the caller's explicit confirmation for this preview. Large orders need a second confirmation."""
    return core.confirm(tok(ctx), confirmation_id)
@mcp.tool()
def confirm_large_order(ctx: Context, confirmation_id: str) -> Confirmation:
    """Record the separate second confirmation required for orders above ₹2000."""
    return core.confirm_large(tok(ctx), confirmation_id)
@mcp.tool()
def place_order(ctx: Context, confirmation_id: str) -> Order:
    """Place an order only after the required confirmation operations have completed."""
    return core.place(tok(ctx), confirmation_id)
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
        return JSONResponse({"token": core.new_user(b["diet"], b.get("allergens", []), b.get("city", "Bengaluru"), b.get("budget", 500))})
    except (KeyError, ValueError) as e:
        return JSONResponse({"error": str(e)}, 400)

if __name__ == "__main__":
    import sys

    # Ensure genie.py uses this exact FastMCP instance.
    sys.modules["server"] = sys.modules[__name__]

    import genie  # Register homepage, static, API and OAuth routes

    mcp.run(transport="streamable-http")

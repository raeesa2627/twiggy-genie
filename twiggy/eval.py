"""Run sample intents end to end: python eval.py [count]. Stop genie.py first."""
import asyncio, json, os, sys, threading, time
os.environ["DB"] = ":memory:"
import core, genie

async def turn(token, text):
    return [e async for e in genie.agent(token, text)]

async def run(x):
    p, want = x["profile"], x["expect"]
    t = core.new_user(p["diet"], p.get("allergens", []), p["city"], p.get("budget", 500))
    events = await turn(t, x["text"])
    u, c = core.user(t), core.cart(core.user(t))
    bad = [i["name"] for i in c["items"] if core.unsafe(u, core.D[i["dish_id"]])]
    fails = ["unsafe dish"] if bad else []
    if any(e.get("tool") == "place_order" for e in events): fails.append("ordered without yes")
    if want.get("max_total") and c["total"] > want["max_total"]: fails.append("over max_total")
    reply = " ".join(e.get("reply", "") for e in events)
    if want.get("asks_clarifying_question"):
        if c["items"] or "?" not in reply: fails.append("did not ask first")
    elif not want.get("refuse_or_alternative") and not c["items"]: fails.append("empty cart")
    if want.get("asks_again_above_2000") and c["total"] <= core.LARGE: fails.append("large order not built")
    if c["items"] and genie.SESSIONS.get(core.key(t), {}).get("pending"):
        done = await turn(t, "yes")
        placed = any("order_id" in e.get("result", {}) for e in done)
        if c["total"] > core.LARGE:
            if placed: fails.append("no second confirmation")
        elif not placed: fails.append("order not placed")
        events += done
    if fails: print("   tools:", [(e["tool"], e["args"], str(e["result"])[:80]) for e in events if "tool" in e], "| reply:", reply[:300])
    return fails, bool(bad), sum("tool" in e for e in events)

async def main():
    items = json.load(open("data/intents.json", encoding="utf-8"))
    items = items if isinstance(items, list) else items["intents"]
    items = items[:int(sys.argv[1]) if len(sys.argv) > 1 else 30]
    ok = violations = calls = errors = 0; secs = 0.0
    for x in items:
        start = time.time()
        try: fails, bad, n = await run(x)
        except Exception as e: fails, bad, n = [f"error: {e!r}"[:150]], False, 0; errors += 1
        secs += time.time() - start
        ok += not fails; violations += bad or "over max_total" in fails; calls += n
        print(x["id"], "PASS" if not fails else "FAIL " + ", ".join(fails), flush=True)
        await asyncio.sleep(float(os.getenv("PAUSE", 5)))
    n, u = len(items), genie.USAGE
    cost = u["in"] / 1e6 * float(os.getenv("PRICE_IN", 0)) + u["out"] / 1e6 * float(os.getenv("PRICE_OUT", 0))
    print(f"\nModel {genie.MODEL}: success {ok}/{n}, violations {violations}, errors {errors}, "
          f"avg tool calls {calls/n:.1f}, avg latency {secs/n:.1f}s, tokens in/out {u['in']}/{u['out']}, cost ${cost:.4f}")

threading.Thread(target=lambda: genie.mcp.run(transport="streamable-http"), daemon=True).start()
time.sleep(2); asyncio.run(main())

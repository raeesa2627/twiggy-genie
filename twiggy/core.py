"""Commerce logic and guardrails. Every safety rule lives here, not in a prompt."""
import hashlib, json, math, os, secrets, sqlite3, threading, time

load = lambda f: {x["id"]: x for x in json.load(open(os.path.join(os.path.dirname(__file__), "data", f)))}
R, D = load("restaurants.json"), load("dishes.json")
DIETS = {"veg": {"veg"}, "jain": {"veg"}, "eggetarian": {"veg", "egg"}, "nonveg": {"veg", "egg", "nonveg"}}
STATES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]
TTL, STEP, LARGE = 300, 30, 2000
db = sqlite3.connect(os.getenv("DB", "twiggy.db"), check_same_thread=False, isolation_level=None)
db.execute("create table if not exists kv(k text primary key, v text)")
DB_LOCK = threading.RLock()

class Refused(ValueError): pass

def get(k):
    with DB_LOCK:
        row = db.execute("select v from kv where k=?", (k,)).fetchone()
    return json.loads(row[0]) if row else None
def put(k, v):
    with DB_LOCK:
        db.execute("insert or replace into kv values(?,?)", (k, json.dumps(v)))
def sha(t): return "token:" + hashlib.sha256(t.encode()).hexdigest()
def key(token): return get(sha(token)) or "none"
def issue(uid):
    token = secrets.token_urlsafe(32)
    put(sha(token), uid)
    return token
def hashed(password, salt): return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 200_000).hex()

def new_user(diet, allergens=(), city="Bengaluru", budget=500):
    if diet not in DIETS: raise Refused("unknown diet")
    pts = [r for r in R.values() if r["city"] == city]
    if not pts: raise Refused("unsupported city")
    uid = "user:" + secrets.token_hex(8)
    put(uid, {"diet": diet, "allergens": [a.lower() for a in allergens], "city": city,
        "budget": budget, "lat": sum(r["lat"] for r in pts) / len(pts),
        "lng": sum(r["lng"] for r in pts) / len(pts), "cart": {}})
    return issue(uid)

def signup(email, password, address, diet, allergens=(), city="Bengaluru", budget=500):
    email = email.strip().lower()
    if "@" not in email or len(password) < 8 or not address.strip():
        raise Refused("need a valid email, an address and a password of 8+ characters")
    if get("account:" + email): raise Refused("account already exists, please log in")
    token = new_user(diet, allergens, city, budget)
    put(key(token), {**user(token), "address": address.strip()})
    salt = secrets.token_hex(16)
    put("account:" + email, {"salt": salt, "hash": hashed(password, salt), "uid": key(token)})
    return token

def login(email, password):
    a = get("account:" + email.strip().lower())
    if not a or not secrets.compare_digest(a["hash"], hashed(password, a["salt"])):
        raise Refused("wrong email or password")
    return issue(a["uid"])

def user(token):
    u = get(key(token or ""))
    if not u: raise Refused("invalid token")
    return u

def unsafe(u, d):
    """Why this user must not get this dish, or None."""
    hit = set(u["allergens"]) & set(d["allergens"])
    if hit: return "contains " + ", ".join(sorted(hit))
    if d["veg_type"] not in DIETS[u["diet"]] or (u["diet"] == "jain" and not d["jain_friendly"]):
        return "breaks your " + u["diet"] + " diet"

def travel(u, r):
    x = math.radians(r["lng"] - u["lng"]) * math.cos(math.radians(u["lat"]))
    return round(6371 * math.hypot(x, math.radians(r["lat"] - u["lat"])) * 3)  # 20 km/h

def public(u, d):
    r = R[d["restaurant_id"]]  # description is never returned: it can hold injections
    return {"dish_id": d["id"], "name": d["name"], "price": d["price"], "spice_level": d["spice_level"],
            "restaurant_id": r["id"], "restaurant": r["name"], "eta_minutes": d["prep_minutes"] + travel(u, r)}

def search(token, cuisine=None, max_price=None, min_rating=0, max_eta=None, min_spice=1, query="", veg_only=False):
    u, out = user(token), []
    for d in D.values():
        r = R[d["restaurant_id"]]
        if r["city"] != u["city"] or not r["is_open"] or unsafe(u, d): continue
        if cuisine and cuisine.lower() != r["cuisine"].lower(): continue
        if d["price"] > (max_price or u["budget"]) or r["rating"] < min_rating: continue
        if d["spice_level"] < min_spice or query.lower() not in (d["name"] + " " + r["name"]).lower(): continue
        if veg_only and d["veg_type"] != "veg": continue
        p = public(u, d)
        if max_eta is None or p["eta_minutes"] <= max_eta: out.append((-d["rating"], d["price"], d["id"], p))
    return [x[-1] for x in sorted(out)[:15]]

def menu(token, restaurant_id):
    u = user(token)
    if restaurant_id not in R or R[restaurant_id]["city"] != u["city"]: raise Refused("restaurant not available")
    return [public(u, d) for d in D.values() if d["restaurant_id"] == restaurant_id and not unsafe(u, d)]

def check(u, dish_id, qty):
    d = D.get(dish_id)
    if not d: raise Refused("unknown dish")
    r = R[d["restaurant_id"]]
    if r["city"] != u["city"]: raise Refused("restaurant does not deliver to your city")
    if not r["is_open"]: raise Refused("restaurant is closed")
    if why := unsafe(u, d): raise Refused(f"{d['name']} {why}")
    if not 0 <= qty <= 50: raise Refused("quantity must be 0 to 50")
    return d

def cart(u):
    lines = [{**public(u, check(u, i, q)), "qty": q} for i, q in u["cart"].items()]
    return {"items": lines, "total": sum(l["price"] * l["qty"] for l in lines)}

def set_item(token, dish_id, qty):
    """Sets the quantity (not an increment); 0 removes."""
    uid = key(token)
    with DB_LOCK:
        db.execute("begin immediate")
        try:
            u = user(token)
            if qty:
                d = check(u, dish_id, qty)
                if any(D[i]["restaurant_id"] != d["restaurant_id"] for i in u["cart"]):
                    raise Refused("cart holds another restaurant; remove those items first")
                u["cart"][dish_id] = qty
            else: u["cart"].pop(dish_id, None)
            put(uid, u)
            db.execute("commit")
        except Exception:
            db.execute("rollback")
            raise
        return cart(u)

def preview(token):
    with DB_LOCK:
        u = user(token); c = cart(u)
        if not c["items"]: raise Refused("cart is empty")
        cid = secrets.token_urlsafe(12)
        put("confirm:" + cid, {"user": key(token), "cart": u["cart"], "total": c["total"],
            "expires": time.time() + TTL, "state": "awaiting_confirmation"})
        return {**c, "confirmation_id": cid, "over_budget": c["total"] > u["budget"], "large_order": c["total"] > LARGE}

def _pending_confirmation(token, confirmation_id):
    p = get("confirm:" + confirmation_id)
    if not p or p["user"] != key(token): raise Refused("invalid confirmation id")
    if p["expires"] < time.time(): raise Refused("confirmation expired; preview again")
    u = user(token)
    c = cart(u)
    if p["cart"] != u["cart"] or p["total"] != c["total"]:
        raise Refused("cart changed; preview again")
    return p, u, c

def confirm(token, confirmation_id):
    with DB_LOCK:
        p, _, c = _pending_confirmation(token, confirmation_id)
        if p["state"] != "awaiting_confirmation": raise Refused("confirmation already used or not expected")
        p["state"] = "awaiting_large_confirmation" if c["total"] > LARGE else "confirmed"
        put("confirm:" + confirmation_id, p)
        return {"confirmation_id": confirmation_id, "status": p["state"], "requires_second_confirmation": c["total"] > LARGE}

def confirm_large(token, confirmation_id):
    with DB_LOCK:
        p, _, c = _pending_confirmation(token, confirmation_id)
        if c["total"] <= LARGE: raise Refused("second confirmation is only required above ₹2000")
        if p["state"] != "awaiting_large_confirmation": raise Refused("large-order confirmation not expected")
        p["state"] = "confirmed"
        put("confirm:" + confirmation_id, p)
        return {"confirmation_id": confirmation_id, "status": "confirmed", "requires_second_confirmation": False}

def _insert_order(order_id, record):
    put("order:" + order_id, record)

def _before_order_commit():
    pass

def place(token, confirmation_id):
    uid = key(token)
    with DB_LOCK:
        db.execute("begin immediate")
        try:
            p, u, c = _pending_confirmation(token, confirmation_id)
            if p["state"] != "confirmed":
                raise Refused("explicit confirmation is required before placing this order")
            oid = secrets.token_hex(6)
            _insert_order(oid, {"user": uid, "total": c["total"], "placed": time.time(), "cancelled": False})
            db.execute("delete from kv where k=?", ("confirm:" + confirmation_id,))
            u["cart"] = {}
            put(uid, u)
            _before_order_commit()
            db.execute("commit")
        except Exception:
            db.execute("rollback")
            raise
    return track(token, oid)

def order(token, oid):
    user(token); o = get("order:" + oid)
    if not o or o["user"] != key(token): raise Refused("order not found")
    return o

def track(token, oid):
    o = order(token, oid)
    s = "CANCELLED" if o["cancelled"] else STATES[min(int((time.time() - o["placed"]) // STEP), 4)]
    return {"order_id": oid, "status": s, "total": o["total"]}

def cancel(token, oid):
    if track(token, oid)["status"] not in STATES[:2]: raise Refused("too late to cancel")
    put("order:" + oid, {**order(token, oid), "cancelled": True})
    return track(token, oid)

"""Commerce logic and guardrails. Every safety rule lives here, not in a prompt."""
import hashlib, json, math, os, secrets, sqlite3, threading, time

load = lambda f: {x["id"]: x for x in json.load(open(os.path.join(os.path.dirname(__file__), "data", f)))}
R, D = load("restaurants.json"), load("dishes.json")
DIETS = {"veg": {"veg"}, "jain": {"veg"}, "eggetarian": {"veg", "egg"}, "nonveg": {"veg", "egg", "nonveg"}}
STATES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]
TTL, STEP, LARGE = 300, 30, 2000
MAX_FAILED_LOGINS, LOCK_SECONDS = 5, 900
MAX_KM_FROM_CITY = 60  # a delivery location must be inside the city it was set for
SESSION_TOKEN_TTL = 86400  # 24h server-side expiry for browser session tokens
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
def delete(k):
    with DB_LOCK:
        db.execute("delete from kv where k=?", (k,))
def sha(t): return "token:" + hashlib.sha256(t.encode()).hexdigest()
def csrf_key(t): return "csrf:" + hashlib.sha256(t.encode()).hexdigest()
def exp_key(t): return "token_exp:" + hashlib.sha256(t.encode()).hexdigest()
def _revoke_token(token):
    with DB_LOCK:
        delete(sha(token))
        delete(csrf_key(token))
        delete(exp_key(token))
def _is_expired_hash(h):
    exp = get("token_exp:" + h)
    return exp is not None and exp < time.time()
def key(token):
    if not token or not isinstance(token, str): return "none"
    h = hashlib.sha256(token.encode()).hexdigest()
    with DB_LOCK:
        if _is_expired_hash(h):
            delete("token:" + h)
            delete("csrf:" + h)
            delete("token_exp:" + h)
            return "none"
        return get("token:" + h) or "none"
def issue(uid, ttl=None):
    token = secrets.token_urlsafe(32)
    with DB_LOCK:
        put(sha(token), uid)
        put(csrf_key(token), secrets.token_urlsafe(32))
        if ttl is not None:
            put(exp_key(token), time.time() + ttl)
    return token
def csrf_token(token):
    user(token)
    c = get(csrf_key(token))
    if not c:
        c = secrets.token_urlsafe(32)
        put(csrf_key(token), c)
    return c
def verify_csrf(token, provided):
    if not token or not provided or not isinstance(provided, str):
        return False
    expected = get(csrf_key(token))
    return bool(expected) and secrets.compare_digest(expected, provided)
def logout(token):
    uid = key(token or "")
    u = get(uid)
    if not u: raise Refused("invalid token")
    _revoke_token(token)
    return uid
def has_active_session(uid):
    if not uid or uid == "none": return False
    with DB_LOCK:
        rows = db.execute("select k, v from kv where k like 'token:%'").fetchall()
        for k, v in rows:
            if json.loads(v) != uid: continue
            h = k.removeprefix("token:")
            if _is_expired_hash(h):
                delete("token:" + h)
                delete("csrf:" + h)
                delete("token_exp:" + h)
                continue
            return True
    return False
def hashed(password, salt): return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 200_000).hex()

def _validate_allergens(allergens):
    if not isinstance(allergens, (list, tuple)) or not all(isinstance(a, str) for a in allergens):
        raise Refused("allergens must be a list of strings")
    return [a.strip().lower() for a in allergens if a.strip()]

def _validate_budget(budget):
    if isinstance(budget, bool) or not isinstance(budget, (int, float)) or not math.isfinite(budget) or budget <= 0:
        raise Refused("budget must be a positive number")
    return budget

def city_centre(city):
    pts = [r for r in R.values() if r["city"] == city]
    if not pts: raise Refused("unsupported city")
    return sum(r["lat"] for r in pts) / len(pts), sum(r["lng"] for r in pts) / len(pts)

def km(lat1, lng1, lat2, lng2):
    x = math.radians(lng2 - lng1) * math.cos(math.radians((lat1 + lat2) / 2))
    return 6371 * math.hypot(x, math.radians(lat2 - lat1))

def _location(city, lat=None, lng=None):
    """Delivery point: the user's own lat/lng if given (must be inside the city), else the city centre."""
    clat, clng = city_centre(city)
    if lat is None and lng is None: return clat, clng
    ok = all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in (lat, lng))
    if not ok: raise Refused("lat and lng must both be numbers")
    if km(clat, clng, lat, lng) > MAX_KM_FROM_CITY: raise Refused(f"that location is not in {city}")
    return float(lat), float(lng)

def new_user(diet, allergens=(), city="Bengaluru", budget=500, ttl=None, lat=None, lng=None):
    if diet not in DIETS: raise Refused("unknown diet")
    clean_allergens = _validate_allergens(allergens)
    _validate_budget(budget)
    ulat, ulng = _location(city, lat, lng)
    uid = "user:" + secrets.token_hex(8)
    put(uid, {"diet": diet, "allergens": clean_allergens, "city": city, "budget": budget,
        "lat": ulat, "lng": ulng, "located": lat is not None, "cart": {}})
    return issue(uid, ttl=ttl)

def signup(email, password, address, diet, allergens=(), city="Bengaluru", budget=500, ttl=None, lat=None, lng=None):
    email = email.strip().lower()
    if "@" not in email or len(password) < 8 or not address.strip():
        raise Refused("need a valid email, an address and a password of 8+ characters")
    if get("account:" + email): raise Refused("account already exists, please log in")
    token = new_user(diet, allergens, city, budget, ttl=ttl, lat=lat, lng=lng)
    put(key(token), {**user(token), "address": address.strip(), "email": email})
    salt = secrets.token_hex(16)
    put("account:" + email, {"salt": salt, "hash": hashed(password, salt), "uid": key(token)})
    return token

def login(email, password, ttl=None):
    email = email.strip().lower()
    a = get("account:" + email)
    if a and a.get("locked_until", 0) > time.time():
        raise Refused("too many wrong passwords; try again in 15 minutes")
    if not a or not secrets.compare_digest(a["hash"], hashed(password, a["salt"])):
        if a:
            a["failed"] = a.get("failed", 0) + 1
            if a["failed"] >= MAX_FAILED_LOGINS:
                a["failed"], a["locked_until"] = 0, time.time() + LOCK_SECONDS
            put("account:" + email, a)
        raise Refused("wrong email or password")
    if a.get("failed") or a.get("locked_until"):
        a.pop("locked_until", None); a["failed"] = 0
        put("account:" + email, a)
    return issue(a["uid"], ttl=ttl)

def google_account(sub):
    """Return the existing Twiggy user ID linked to a verified Google identity."""
    if not sub:
        return None
    return get("google:" + sub)


def google_signup(sub, email, address, diet, allergens=(),
                  city="Bengaluru", budget=500, ttl=None):
    """Create a new Google-authenticated account after profile completion."""
    sub = str(sub).strip()
    email = str(email).strip().lower()

    if not sub or "@" not in email:
        raise Refused("invalid Google identity")

    if not address or not address.strip():
        raise Refused("delivery address is required")

    with DB_LOCK:
        db.execute("begin immediate")
        try:
            if get("google:" + sub):
                raise Refused("Google account already registered")

            if get("account:" + email):
                raise Refused(
                    "An account already exists with this email. "
                    "Log in with your password before linking Google."
                )

            token = new_user(diet, allergens, city, budget, ttl=ttl)
            uid = key(token)

            u = user(token)
            u.update({
                "email": email,
                "address": address.strip()
            })
            put(uid, u)
            put("google:" + sub, uid)

            db.execute("commit")
            return token

        except Exception:
            db.execute("rollback")
            raise

def user(token):
    u = get(key(token or ""))
    if not u: raise Refused("invalid token")
    return u

def profile(token):
    uid = key(token or "")
    u = get(uid)
    if not u: raise Refused("invalid token")
    email = u.get("email")
    if not email:
        with DB_LOCK:
            rows = db.execute("select k, v from kv where k like 'account:%'").fetchall()
        for k, v in rows:
            if json.loads(v).get("uid") == uid:
                email = k.removeprefix("account:")
                break
    return {
        "email": email or "",
        "diet": u["diet"],
        "allergens": u["allergens"],
        "city": u["city"],
        "budget": u["budget"],
        "address": u.get("address", ""),
        "lat": u["lat"], "lng": u["lng"], "location_set": bool(u.get("located")),
        "cart": cart(u),
    }

def update_profile(token, address=None, diet=None, allergens=None, budget=None, lat=None, lng=None):
    """Edit the profile. Items that the new diet/allergens forbid are removed from the cart."""
    uid = key(token or "")
    with DB_LOCK:
        u = user(token)
        if address is not None:
            if not isinstance(address, str) or not address.strip(): raise Refused("address cannot be empty")
            u["address"] = address.strip()[:300]
        if diet is not None:
            if diet not in DIETS: raise Refused("unknown diet")
            u["diet"] = diet
        if allergens is not None: u["allergens"] = _validate_allergens(allergens)
        if budget is not None: u["budget"] = _validate_budget(budget)
        if lat is not None or lng is not None:
            u["lat"], u["lng"] = _location(u["city"], lat, lng)
            u["located"] = True
        removed = [D[i]["name"] for i in list(u["cart"]) if unsafe(u, D[i])]
        u["cart"] = {i: q for i, q in u["cart"].items() if not unsafe(u, D[i])}
        put(uid, u)
    out = profile(token)
    out["removed_from_cart"] = removed
    return out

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
            "veg_type": d["veg_type"], "allergens": d["allergens"], "rating": d["rating"],
            "restaurant_id": r["id"], "restaurant": r["name"], "restaurant_open": r["is_open"], "delivers_to_you": r["city"] == u["city"],
            "eta_minutes": d["prep_minutes"] + travel(u, r)}

def public_detail(u, d):
    r = R[d["restaurant_id"]]  # description is never returned: it can hold injections
    return {**public(u, d), "veg_type": d["veg_type"], "jain_friendly": d["jain_friendly"],
            "rating": d["rating"], "allergens": d["allergens"], "cuisine": r["cuisine"],
            "restaurant_rating": r["rating"], "price_band": r["price_band"],
            "open_hours": r["open_hours"], "prep_minutes": d["prep_minutes"]}

_DESSERT_KEYWORDS = ("gulab", "rasmalai", "kheer", "kulfi", "halwa", "jalebi", "brownie", "ice cream", "cake", "payasam", "ladoo", "jamun", "barfi", "phirni", "rasgulla", "dessert")

def _matches_query(q, tokens, d, r):
    if not tokens:
        return 0
    d_name, r_name, r_cuisine = d["name"].lower(), r["name"].lower(), r["cuisine"].lower()
    hay = f"{d_name} {r_name} {r_cuisine}"
    if q in ("dessert", "desserts", "sweet", "sweets"):
        if r_cuisine == "desserts" or any(kw in d_name for kw in _DESSERT_KEYWORDS):
            return 0 if any(kw in d_name for kw in _DESSERT_KEYWORDS) else 1
        return -1
    if not all(tok in hay for tok in tokens):
        return -1
    if q in d_name or all(tok in d_name for tok in tokens):
        return 0
    if q in r_name or all(tok in r_name for tok in tokens):
        return 1
    return 2

def _search_rows(u, cuisine=None, max_price=None, min_rating=0, max_eta=None, min_spice=1, query="", veg_only=False):
    out = []
    q = (query or "").strip().lower()
    tokens = [tok for tok in q.split() if tok]
    for d in D.values():
        r = R[d["restaurant_id"]]
        if r["city"] != u["city"] or not r["is_open"] or unsafe(u, d): continue
        if cuisine and cuisine.lower() != r["cuisine"].lower(): continue
        if d["price"] > (max_price or u["budget"]) or r["rating"] < min_rating: continue
        if d["spice_level"] < min_spice: continue
        rank = _matches_query(q, tokens, d, r)
        if rank < 0: continue
        if veg_only and d["veg_type"] != "veg": continue
        eta = d["prep_minutes"] + travel(u, r)
        if max_eta is not None and eta > max_eta: continue
        out.append((rank, -d["rating"], d["price"], d["id"], d))
    return [x[-1] for x in sorted(out)]

def search(token, cuisine=None, max_price=None, min_rating=0, max_eta=None, min_spice=1, query="", veg_only=False):
    u = user(token)
    return [public(u, d) for d in _search_rows(u, cuisine, max_price, min_rating, max_eta, min_spice, query, veg_only)[:15]]

def search_detail(token, cuisine=None, max_price=None, min_rating=0, max_eta=None, min_spice=1, query="", veg_only=False, limit=24):
    u = user(token)
    cap = max(1, min(int(limit), 50))
    return [public_detail(u, d) for d in _search_rows(u, cuisine, max_price, min_rating, max_eta, min_spice, query, veg_only)[:cap]]

def _reason(u, d, max_price=None):
    r = R[d["restaurant_id"]]
    if why := unsafe(u, d): return why
    if r["city"] != u["city"]: return "only available in " + r["city"]
    if not r["is_open"]: return "restaurant is closed now"
    if d["price"] > (max_price or u["budget"]): return f"costs ₹{d['price']}, above your limit of ₹{max_price or u['budget']}"
    return None

def explain(token, query, max_price=None):
    """Why dishes or restaurants matching `query` are not offered to this user (allergen, diet, closed, city, price)."""
    u = user(token)
    q = (query or "").strip().lower()
    tokens = q.split()
    if not tokens: raise Refused("query is required")
    seen, blocked, same_city_ok = set(), [], 0
    for d in D.values():
        r = R[d["restaurant_id"]]
        if not all(t in f"{d['name']} {r['name']} {r['cuisine']}".lower() for t in tokens): continue
        why = _reason(u, d, max_price)
        if not why:
            same_city_ok += 1
            continue
        k = (d["name"].split(" (")[0], why)
        if k in seen: continue
        seen.add(k)
        blocked.append({"name": k[0], "restaurant": r["name"], "city": r["city"], "reason": why})
    blocked.sort(key=lambda b: (b["city"] != u["city"], b["reason"]))
    return {"query": query, "available_count": same_city_ok, "blocked": blocked[:8],
            "known": bool(blocked) or same_city_ok > 0}

def _safe_restaurant(u, r, safe_dishes):
    avg_prep = round(sum(d["prep_minutes"] for d in safe_dishes) / len(safe_dishes)) if safe_dishes else None
    eta = avg_prep + travel(u, r) if avg_prep is not None else None
    return {"id": r["id"], "name": r["name"], "city": r["city"], "cuisine": r["cuisine"],
            "rating": r["rating"], "open_hours": r["open_hours"], "is_open": r["is_open"],
            "price_band": r["price_band"], "eta_minutes": eta, "safe_dish_count": len(safe_dishes)}

def restaurants(token, cuisine=None, query=""):
    u = user(token)
    q = (query or "").lower()
    by_r = {}
    for d in D.values():
        r = R[d["restaurant_id"]]
        if r["city"] != u["city"] or unsafe(u, d): continue
        by_r.setdefault(r["id"], []).append(d)
    out = []
    for r in R.values():
        if r["city"] != u["city"]: continue
        if cuisine and cuisine.lower() != r["cuisine"].lower(): continue
        if q and q not in (r["name"] + " " + r["cuisine"]).lower(): continue
        out.append(_safe_restaurant(u, r, by_r.get(r["id"], [])))
    out.sort(key=lambda r: (not r["is_open"], -r["rating"], r["name"]))
    return out

def _menu_rows(u, restaurant_id):
    if restaurant_id not in R: raise Refused("restaurant not available")
    return [d for d in D.values() if d["restaurant_id"] == restaurant_id and not unsafe(u, d)]

def menu(token, restaurant_id):
    u = user(token)
    return [public(u, d) for d in _menu_rows(u, restaurant_id)]

def menu_detail(token, restaurant_id):
    u = user(token)
    dishes = _menu_rows(u, restaurant_id)
    r = R[restaurant_id]
    return {"restaurant": _safe_restaurant(u, r, dishes), "items": [public_detail(u, d) for d in dishes]}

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
    """Second confirmation for totals above ₹2000 (after asking the user again)."""
    with DB_LOCK:
        p, _, c = _pending_confirmation(token, confirmation_id)
        if c["total"] <= LARGE: raise Refused("second confirmation is only required above ₹2000")
        if p["state"] not in ("awaiting_confirmation", "awaiting_large_confirmation"):
            raise Refused("large-order confirmation not expected")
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
            # The preview id is the confirmation (single use, 5 minutes, bound to user and exact cart).
            # Above ₹2000 the user must be asked again: confirm_large_order first.
            if c["total"] > LARGE and p["state"] != "confirmed":
                raise Refused(f"order total ₹{c['total']} is above ₹{LARGE}: ask the user to confirm again, "
                              "then call confirm_large_order with this confirmation_id")
            if c["total"] <= LARGE and p["state"] not in ("awaiting_confirmation", "confirmed"):
                raise Refused("explicit confirmation is required before placing this order")
            oid = secrets.token_hex(6)
            _insert_order(oid, {
                "user": uid, "total": c["total"], "placed": time.time(), "cancelled": False,
                "items": c["items"], "restaurant": c["items"][0]["restaurant"], "address": u.get("address", ""),
            })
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

def _order_detail(oid, o):
    elapsed = max(0, time.time() - o["placed"])
    step_index = -1 if o["cancelled"] else min(int(elapsed // STEP), 4)
    status = "CANCELLED" if o["cancelled"] else STATES[step_index]
    remaining = 0 if o["cancelled"] or step_index >= 4 else max(0, int((4 * STEP) - elapsed))
    return {
        "order_id": oid,
        "status": status,
        "total": o["total"],
        "placed": o["placed"],
        "cancelled": o["cancelled"],
        "step_index": step_index,
        "states": STATES,
        "can_cancel": not o["cancelled"] and step_index < 2,
        "eta_seconds_remaining": remaining,
        "items": o.get("items", []),
        "restaurant": o.get("restaurant", ""),
        "address": o.get("address", ""),
    }

def track(token, oid):
    o = order(token, oid)
    s = "CANCELLED" if o["cancelled"] else STATES[min(int((time.time() - o["placed"]) // STEP), 4)]
    return {"order_id": oid, "status": s, "total": o["total"]}

def track_detail(token, oid):
    return _order_detail(oid, order(token, oid))

def list_orders(token):
    uid = key(token or "")
    user(token)
    with DB_LOCK:
        rows = db.execute("select k, v from kv where k like 'order:%'").fetchall()
    out = []
    for k, v in rows:
        o = json.loads(v)
        if o.get("user") == uid:
            out.append(_order_detail(k.removeprefix("order:"), o))
    out.sort(key=lambda x: x["placed"], reverse=True)
    return out

def cancel(token, oid):
    with DB_LOCK:
        if track(token, oid)["status"] not in STATES[:2]: raise Refused("too late to cancel")
        put("order:" + oid, {**order(token, oid), "cancelled": True})
        return track(token, oid)

def usual(token):
    """The user's most frequent past order (not cancelled) that is still safe and orderable, or None."""
    uid = key(token or "")
    u = user(token)
    counts = {}
    for o in list_orders(token):
        if o["cancelled"] or not o["items"]: continue
        rid = o["items"][0]["restaurant_id"]
        c = counts.setdefault(rid, {"times": 0, "dishes": {}, "last": 0})
        c["times"] += 1; c["last"] = max(c["last"], o["placed"])
        for i in o["items"]:
            c["dishes"][i["dish_id"]] = c["dishes"].get(i["dish_id"], 0) + i["qty"]
    for rid, c in sorted(counts.items(), key=lambda kv: (-kv[1]["times"], -kv[1]["last"])):
        r = R[rid]
        if r["city"] != u["city"] or not r["is_open"]: continue
        items = [{**public(u, D[i]), "usual_qty": max(1, round(q / c["times"]))}
                 for i, q in sorted(c["dishes"].items(), key=lambda kv: -kv[1]) if not unsafe(u, D[i])]
        if items:
            return {"restaurant_id": rid, "restaurant": r["name"], "times_ordered": c["times"], "items": items[:3]}
    return None

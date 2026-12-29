from flask import Flask, render_template, request, jsonify, make_response, redirect, send_from_directory, abort
import requests
from bs4 import BeautifulSoup
import hashlib
import hmac
import os
import json

app = Flask(__name__)

# Cache client at startup — avoid re-instantiating on every request
_claude_client = None
def get_claude_client():
    global _claude_client
    if _claude_client is not None:
        return _claude_client
    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key:
        return None
    import anthropic
    _claude_client = anthropic.Anthropic(api_key=api_key)
    return _claude_client

def count_trump_mentions():
    try:
        url = "https://www.smh.com.au"
        headers = {"User-Agent": "Mozilla/5.0"}
        response = requests.get(url, headers=headers, timeout=6)
        if response.status_code == 200:
            soup = BeautifulSoup(response.text, "html.parser")
            text = soup.get_text().lower()
            return text.count("trump")
    except Exception:
        pass
    return 0

@app.route("/ping")
def ping():
    return jsonify({"ok": True})

@app.route("/")
def index():
    return render_template("home.html")

# Pages for Vito alone, and the API calls behind them. The repo is public, so the password lives
# only in the PRIVATE_PAGE_PASSWORD variable on Railway. With no variable set, they stay shut.
PRIVATE_PAGES = {"private_home", "trump", "property_check", "heartstring"}
PRIVATE_APIS = {"analyze_note", "generate_insights", "test_ntfy"}
PRIVATE_COOKIE = "private_pages"

def private_token(password):
    """Cookie value that proves the password was entered. Changing the password voids it."""
    return hmac.new(password.encode(), b"private-pages", hashlib.sha256).hexdigest()

@app.before_request
def require_password():
    if request.endpoint not in PRIVATE_PAGES | PRIVATE_APIS:
        return None
    password = os.environ.get("PRIVATE_PAGE_PASSWORD")
    if not password:
        return "Set PRIVATE_PAGE_PASSWORD in Railway to open this page.", 503, {"Content-Type": "text/plain"}
    cookie = request.cookies.get(PRIVATE_COOKIE, "")
    if hmac.compare_digest(cookie.encode(), private_token(password).encode()):
        return None if request.method != "POST" or request.endpoint in PRIVATE_APIS else redirect(request.path, 303)
    if request.endpoint in PRIVATE_APIS:
        return jsonify({"error": "password needed"}), 401
    if request.method != "POST":
        return render_template("login.html", wrong=False)
    if not hmac.compare_digest(request.form.get("password", "").encode(), password.encode()):
        return render_template("login.html", wrong=True), 401
    response = redirect(request.path, 303)
    response.set_cookie(PRIVATE_COOKIE, private_token(password), max_age=90 * 24 * 3600,
                        secure=True, httponly=True, samesite="Lax")
    return response

@app.after_request
def keep_private_pages_out_of_caches(response):
    if request.endpoint in PRIVATE_PAGES | PRIVATE_APIS:
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Robots-Tag"] = "noindex"
    return response

# The old front page. Nothing public links here.
@app.route("/mine", methods=["GET", "POST"])
def private_home():
    return render_template("private_home.html")

@app.route("/trump", methods=["GET", "POST"])
def trump():
    mention_count = count_trump_mentions()
    return render_template("trump.html", mention_count=mention_count)

@app.route("/property", methods=["GET", "POST"])
def property_check():
    return render_template("property.html")

@app.route("/heartstring", methods=["GET", "POST"])
def heartstring():
    return render_template("heartstring.html")

@app.route("/olivia")
def olivia():
    return render_template("olivia.html")

# Michel runs entirely in the visitor's browser. These headers stop the page from loading
# anything from, or sending anything to, any other site.
MICHEL_CSP = (
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; "
    "object-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
)
MICHEL_WASM = {"vision_wasm_internal.wasm", "ort-wasm-simd-threaded.wasm"}

@app.route("/michel")
def michel():
    response = make_response(render_template("michel.html"))
    response.headers["Content-Security-Policy"] = MICHEL_CSP
    response.headers["Permissions-Policy"] = "camera=(self), microphone=()"
    return response

@app.route("/michel/wasm/<name>")
def michel_wasm(name):
    if name not in MICHEL_WASM:
        abort(404)
    response = send_from_directory("static/michel/vendor", name + ".gz", mimetype="application/wasm")
    response.headers["Content-Encoding"] = "gzip"
    return response

@app.route("/api/test-ntfy")
def test_ntfy():
    """Diagnostic endpoint — shows exactly what ntfy returns."""
    topic = os.environ.get("NTFY_TOPIC")
    if not topic:
        return jsonify({"error": "NTFY_TOPIC env var not set"})
    try:
        r = requests.post(
            f"https://ntfy.sh/{topic}",
            data=b"Test notification from jamespelosi.com",
            headers={
                "Title": "Test notification",
                "Priority": "high",
                "Tags": "white_check_mark",
            },
            timeout=10,
        )
        return jsonify({
            "topic": topic,
            "ntfy_url": f"https://ntfy.sh/{topic}",
            "status_code": r.status_code,
            "response": r.text[:500],
        })
    except Exception as e:
        return jsonify({"error": str(e)})

@app.route("/api/olivia-submit", methods=["POST"])
def olivia_submit():
    try:
        data = request.get_json(silent=True) or {}
        availability = data.get("availability", [])
        avail_comment = (data.get("avail_comment") or "").strip()
        activity = data.get("activity", [])
        if isinstance(activity, str):
            activity = [activity]
        envelope_opened = data.get("envelope_opened", False)

        avail_str = ", ".join(availability) if availability else "(none selected)"
        activity_str = ", ".join(activity) if activity else "(none selected)"
        envelope_str = "Yes — she opened it" if envelope_opened else "No — left it sealed"

        lines = [
            f"Availability: {avail_str}",
            f"Clarification: {avail_comment or '(none)'}",
            "",
            f"Activity: {activity_str}",
            "",
            f"Opened the envelope: {envelope_str}",
        ]
        message = "\n".join(lines)

        # Notification is best-effort — never block a successful submission
        ntfy_error = None
        topic = os.environ.get("NTFY_TOPIC")
        if topic:
            try:
                r = requests.post(
                    f"https://ntfy.sh/{topic}",
                    data=message.encode("utf-8"),
                    headers={
                        "Title": "Olivia replied",
                        "Priority": "high",
                        "Tags": "rose",
                    },
                    timeout=8,
                )
                ntfy_error = None if r.status_code == 200 else f"ntfy status {r.status_code}: {r.text[:200]}"
            except Exception as e:
                ntfy_error = str(e)

        return jsonify({"ok": True, "ntfy_error": ntfy_error})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e), "stage": "submission"})

@app.route("/api/analyze-note", methods=["POST"])
def analyze_note():
    try:
        client = get_claude_client()
        if not client:
            return jsonify({"field": None})

        data = request.get_json()
        note = data.get("note", "").strip()
        person = data.get("person", {})
        if not note:
            return jsonify({"field": None})

        prompt = f"""Analyze this note about {person.get('name', 'someone')} and extract ALL profile updates mentioned.

Current profile:
  job: {person.get('job') or 'not set'}
  loves/interests: {person.get('loves') or 'not set'}
  dislikes: {person.get('dislikes') or 'not set'}
  birthday: {person.get('bday') or 'not set'}

Note: "{note}"

Extract every definitive factual update to THIS person's profile. Respond with ONLY valid JSON:
{{"updates": [{{"field": "job", "value": "Lawyer", "summary": "started working as a Lawyer"}}, {{"field": "loves", "value": "hiking", "summary": "loves hiking"}}]}}

Valid fields: job, loves, dislikes, bday
For loves/dislikes: return just the single new item to add (one entry per item).
For job: return the complete new title.
For bday: return in format like "March 5" or "1990-03-05".
If nothing clearly maps to a profile field, respond with ONLY: {{"updates": []}}
Only extract definitive statements, not guesses or things about other people."""

        message = client.messages.create(
            model="claude-haiku-4-5-20251001",
            max_tokens=300,
            timeout=12.0,
            messages=[{"role": "user", "content": prompt}]
        )
        raw = message.content[0].text.strip()
        parsed = json.loads(raw)
        if 'updates' in parsed:
            return jsonify(parsed)
        elif parsed.get('field'):
            return jsonify({"updates": [{"field": parsed['field'], "value": parsed['value'], "summary": parsed.get('summary','')}]})
        else:
            return jsonify({"updates": []})
    except Exception:
        return jsonify({"updates": []})

@app.route("/api/generate-insights", methods=["POST"])
def generate_insights():
    try:
        client = get_claude_client()
        if not client:
            return jsonify({"error": "no key"})

        data = request.get_json()
        people_data = data.get("people", [])

        context_parts = []
        for p in people_data:
            notes = [n["text"] for n in p.get("recentNotes", [])[:4]]
            events = [e["name"] + " on " + e["date"] for e in p.get("events", [])]
            context_parts.append(
                f"\n{p['name']} ({p['rel']}):"
                f"\n  Job: {p.get('job') or 'unknown'}"
                f"\n  Loves: {p.get('loves') or 'unknown'}"
                f"\n  Dislikes: {p.get('dislikes') or 'unknown'}"
                f"\n  Upcoming: {', '.join(events) or 'none'}"
                f"\n  Recent notes: {'; '.join(notes) or 'none'}"
            )

        prompt = f"""You help someone maintain meaningful relationships. Generate personalised insights based on what they know about these people.

Circle:{''.join(context_parts)}

Respond ONLY with valid JSON in exactly this format:
{{
  "reflection": {{"person": "Name", "text": "A warm, specific, actionable 1-2 sentence reflection about one person, referencing something concrete from their notes or upcoming events."}},
  "questions": [
    {{"person": "Name", "items": ["specific question 1", "specific question 2", "specific question 3"]}}
  ]
}}

Rules:
- One reflection total, pick the most interesting person/situation
- One entry in questions per person
- Questions must be specific to their actual situation, not generic
- Tone: warm, caring, like a thoughtful friend"""

        message = client.messages.create(
            model="claude-haiku-4-5-20251001",
            max_tokens=700,
            timeout=20.0,
            messages=[{"role": "user", "content": prompt}]
        )
        result = json.loads(message.content[0].text.strip())
        return jsonify(result)
    except Exception as e:
        return jsonify({"error": str(e)})

if __name__ == "__main__":
    app.run( host="0.0.0.0", port=5000)

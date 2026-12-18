"""Private SATARK accounts, paired contacts and opt-in emergency alerts."""
import base64
import hashlib
import os
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from urllib.parse import urlsplit

import httpx
import pyotp
import qrcode
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from cryptography.fernet import Fernet
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, model_validator
from qrcode.image.svg import SvgPathImage

HASHER = PasswordHasher()
SESSION_SECONDS = 8 * 3600
COOKIE = "satark_session"


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def initialize(directory):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    key = directory / "otp.key"
    if not key.exists():
        if (directory / "accounts.sqlite3").exists():
            raise RuntimeError("Restore the original SATARK OTP key before starting.")
        with key.open("xb") as handle:
            key.chmod(0o600)
            handle.write(Fernet.generate_key())
    with closing(sqlite3.connect(directory / "accounts.sqlite3")) as db:
        db.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY, name TEXT UNIQUE, password TEXT, otp BLOB, last_step INTEGER);
        CREATE TABLE IF NOT EXISTS enrollment (
          token TEXT PRIMARY KEY, name TEXT, password TEXT, otp BLOB, expires INTEGER);
        CREATE TABLE IF NOT EXISTS sessions (
          token TEXT PRIMARY KEY, owner TEXT REFERENCES users, expires INTEGER);
        CREATE TABLE IF NOT EXISTS invites (
          token TEXT PRIMARY KEY, recipient TEXT UNIQUE REFERENCES users, expires INTEGER);
        CREATE TABLE IF NOT EXISTS contacts (
          sender TEXT REFERENCES users, recipient TEXT REFERENCES users,
          PRIMARY KEY(sender, recipient));
        CREATE TABLE IF NOT EXISTS alerts (
          id TEXT PRIMARY KEY, sender TEXT REFERENCES users, created INTEGER,
          lat REAL, lon REAL, delivery TEXT, resolved INTEGER);
        CREATE TABLE IF NOT EXISTS inbox (
          alert TEXT REFERENCES alerts ON DELETE CASCADE, recipient TEXT REFERENCES users,
          acknowledged INTEGER, PRIMARY KEY(alert, recipient));
        CREATE TABLE IF NOT EXISTS attempts (
          bucket TEXT PRIMARY KEY, starts INTEGER, attempts INTEGER);
        CREATE INDEX IF NOT EXISTS alerts_by_sender ON alerts(sender, created);
        CREATE INDEX IF NOT EXISTS inbox_by_recipient ON inbox(recipient, alert);
        """)
    return Fernet(key.read_bytes())


@contextmanager
def transaction(request):
    path = request.app.state.directory / "accounts.sqlite3"
    with closing(sqlite3.connect(path, timeout=5)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        with db:
            db.execute("BEGIN IMMEDIATE")
            yield db


def housekeeping(app):
    now = int(time.time())
    with closing(sqlite3.connect(app.state.directory / "accounts.sqlite3", timeout=5)) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        for table in ("sessions", "enrollment", "invites"):
            db.execute(f"DELETE FROM {table} WHERE expires<=?", (now,))
        db.execute("DELETE FROM alerts WHERE created<=?", (now - 86400,))
        db.execute("UPDATE alerts SET delivery='unknown' WHERE delivery='pending' AND created<?",
                   (now - 60,))
        db.execute("DELETE FROM attempts WHERE starts<=?", (now - 3600,))


def throttle(request, bucket, maximum, seconds=300):
    now = int(time.time())
    with transaction(request) as db:
        key = digest(bucket)
        row = db.execute("SELECT * FROM attempts WHERE bucket=?", (key,)).fetchone()
        if not row or row["starts"] + seconds <= now:
            db.execute("INSERT OR REPLACE INTO attempts VALUES(?,?,1)", (key, now))
        elif row["attempts"] >= maximum:
            raise HTTPException(429, "Too many attempts. Please wait and retry.")
        else:
            db.execute("UPDATE attempts SET attempts=attempts+1 WHERE bucket=?", (key,))


def protect(request: Request):
    if request.url.scheme != "https" and request.url.hostname not in (
        "localhost", "127.0.0.1", "::1"
    ):
        raise HTTPException(403, "Use HTTPS for accounts and alerts.")
    if request.method != "GET":
        # No cross-origin permissions. Browser forms cannot set this custom header.
        if request.headers.get("X-Satark") != "1" or request.headers.get(
            "origin", str(request.base_url).rstrip("/")
        ) != str(request.base_url).rstrip("/"):
            raise HTTPException(403, "Use the same-origin SATARK client.")
        if request.url.path.endswith(("/enroll", "/login", "/verify", "/pair")):
            throttle(request, f"ip:{request.client.host}:{request.url.path}", 20)


router = APIRouter(prefix="/api/safety", dependencies=[Depends(protect)])


def current(request: Request):
    with transaction(request) as db:
        user = db.execute("""SELECT users.id, name FROM sessions JOIN users ON owner=users.id
            WHERE token=? AND expires>?""",
            (digest(request.cookies.get(COOKIE, "")), int(time.time()))).fetchone()
    if not user:
        raise HTTPException(401, "Sign in to use private alerts.")
    return user["id"]


class Credentials(BaseModel):
    name: str = Field(pattern=r"^[a-zA-Z0-9_-]{3,32}$")
    password: str = Field(min_length=12, max_length=128)


class Verify(BaseModel):
    token: str = Field(min_length=20, max_length=100)
    code: str = Field(pattern=r"^[0-9]{6}$")


class Login(Credentials):
    code: str = Field(pattern=r"^[0-9]{6}$")


def start_session(request, response, db, uid):
    token = secrets.token_urlsafe(32)
    db.execute("DELETE FROM sessions WHERE token=?", (digest(request.cookies.get(COOKIE, "")),))
    db.execute("INSERT INTO sessions VALUES(?,?,?)",
               (digest(token), uid, int(time.time()) + SESSION_SECONDS))
    response.set_cookie(COOKIE, token, max_age=SESSION_SECONDS, httponly=True,
                        secure=request.url.scheme == "https", samesite="strict")
    return {"ok": True}


@router.post("/enroll")
def enroll(body: Credentials, request: Request):
    name = body.name.lower()
    token, secret = secrets.token_urlsafe(32), pyotp.random_base32()
    password = HASHER.hash(body.password)
    encrypted = request.app.state.cipher.encrypt(secret.encode())
    with transaction(request) as db:
        if db.execute("SELECT 1 FROM users WHERE name=?", (name,)).fetchone():
            raise HTTPException(409, "Choose another username.")
        db.execute("INSERT INTO enrollment VALUES(?,?,?,?,?)",
                   (digest(token), name, password, encrypted, int(time.time()) + 600))
    uri = pyotp.TOTP(secret).provisioning_uri(name, issuer_name="SATARK")
    svg = qrcode.make(uri, image_factory=SvgPathImage).to_string()
    return {"token": token, "secret": secret, "qr": base64.b64encode(svg).decode()}


def otp_step(request, row, code):
    secret = request.app.state.cipher.decrypt(row["otp"]).decode()
    step = int(time.time()) // 30
    if not secrets.compare_digest(pyotp.TOTP(secret).at(step * 30), code):
        raise HTTPException(401, "Invalid credentials or expired code.")
    return step


@router.post("/verify")
def verify(body: Verify, request: Request, response: Response):
    token = digest(body.token)
    throttle(request, f"verify:{token}", 6)
    with transaction(request) as db:
        row = db.execute("SELECT * FROM enrollment WHERE token=? AND expires>?",
                         (token, int(time.time()))).fetchone()
        if not row:
            raise HTTPException(400, "Enrollment expired. Start again.")
        step = otp_step(request, row, body.code)
        uid = secrets.token_hex(16)
        db.execute("INSERT INTO users VALUES(?,?,?,?,?)",
                   (uid, row["name"], row["password"], row["otp"], step))
        db.execute("DELETE FROM enrollment WHERE name=?", (row["name"],))
        return start_session(request, response, db, uid)


@router.post("/login")
def login(body: Login, request: Request, response: Response):
    name = body.name.lower()
    throttle(request, f"login:{name}", 10)
    with transaction(request) as db:
        row = db.execute("SELECT * FROM users WHERE name=?", (name,)).fetchone()
    try:
        HASHER.verify(row["password"] if row else request.app.state.dummy, body.password)
    except VerifyMismatchError:
        raise HTTPException(401, "Invalid credentials or expired code.") from None
    if not row:
        raise HTTPException(401, "Invalid credentials or expired code.")
    step = otp_step(request, row, body.code)
    with transaction(request) as db:
        if not db.execute("UPDATE users SET last_step=? WHERE id=? AND last_step<?",
                          (step, row["id"], step)).rowcount:
            raise HTTPException(401, "Code already used. Wait for the next code.")
        return start_session(request, response, db, row["id"])


@router.post("/logout")
def logout(request: Request, response: Response):
    with transaction(request) as db:
        db.execute("DELETE FROM sessions WHERE token=?", (digest(request.cookies.get(COOKIE, "")),))
    response.delete_cookie(COOKIE)
    return {"ok": True}


@router.post("/invite")
def invite(request: Request, uid=Depends(current)):
    code = secrets.token_urlsafe(16)
    with transaction(request) as db:
        db.execute("INSERT OR REPLACE INTO invites VALUES(?,?,?)",
                   (digest(code), uid, int(time.time()) + 600))
    return {"code": code}


class Pair(BaseModel):
    code: str = Field(min_length=20, max_length=64)


@router.post("/pair")
def pair(body: Pair, request: Request, uid=Depends(current)):
    with transaction(request) as db:
        row = db.execute("DELETE FROM invites WHERE token=? AND expires>? RETURNING recipient",
                         (digest(body.code), int(time.time()))).fetchone()
        if not row or row[0] == uid:
            raise HTTPException(400, "Invalid or expired invitation.")
        db.execute("INSERT OR IGNORE INTO contacts VALUES(?,?)", (uid, row[0]))
    return {"ok": True}


@router.post("/remove/{other}")
def remove(other: str, request: Request, uid=Depends(current)):
    with transaction(request) as db:
        db.execute("DELETE FROM contacts WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?)",
                   (uid, other, other, uid))
        for sender, recipient in [(uid, other), (other, uid)]:
            db.execute("DELETE FROM inbox WHERE recipient=? AND alert IN (SELECT id FROM alerts WHERE sender=?)",
                       (recipient, sender))
    return {"ok": True}


def destination(uid):
    url = os.getenv("SATARK_DISPATCH_URL", "")
    if (urlsplit(url).scheme == "https" and urlsplit(url).hostname and os.getenv("SATARK_DISPATCH_TOKEN")
            and uid in os.getenv("SATARK_DISPATCH_USERS", "").split(",")):
        return url
    return None


def deliver(request, url, payload):
    """Only a configured service can accept a dispatch request. Never infer arrival."""
    status = "unknown"
    try:
        response = httpx.post(url, json=payload, timeout=8, headers={
            "Authorization": "Bearer " + os.environ["SATARK_DISPATCH_TOKEN"],
            "Idempotency-Key": payload["id"],
        })
        status = "accepted" if response.is_success else "rejected"
    except httpx.HTTPError:
        pass  # A timeout is ambiguous; do not blindly submit a second emergency request.
    with transaction(request) as db:
        db.execute("UPDATE alerts SET delivery=? WHERE id=?", (status, payload["id"]))


class SOS(BaseModel):
    lat: float | None = Field(None, ge=-90, le=90)
    lon: float | None = Field(None, ge=-180, le=180)
    dispatch: bool = False
    recipients: list[str] = Field(max_length=100)

    @model_validator(mode="after")
    def coordinates(self):
        if (self.lat is None) != (self.lon is None):
            raise ValueError("Both coordinates are required.")
        return self


@router.post("/sos", status_code=201)
def send(body: SOS, request: Request, tasks: BackgroundTasks, uid=Depends(current)):
    url = destination(uid) if body.dispatch else None
    if body.dispatch and not url:
        raise HTTPException(409, "Responder connection unavailable. Call emergency services.")
    now, aid = int(time.time()), secrets.token_hex(16)
    with transaction(request) as db:
        paired = {r[0] for r in db.execute("SELECT recipient FROM contacts WHERE sender=?", (uid,))}
        if set(body.recipients) != paired or (not paired and not url):
            raise HTTPException(409, "Review your connected contacts before sending.")
        if db.execute("SELECT 1 FROM alerts WHERE sender=? AND created>?", (uid, now - 30)).fetchone():
            raise HTTPException(429, "An alert was sent in the last 30 seconds. Check its status.")
        db.execute("INSERT INTO alerts VALUES(?,?,?,?,?,?,NULL)",
                   (aid, uid, now, body.lat, body.lon, "pending" if url else "off"))
        db.executemany("INSERT INTO inbox VALUES(?,?,NULL)", [(aid, r) for r in paired])
    if url:
        tasks.add_task(deliver, request, url, {"id": aid, "sender_id": uid, "created": now,
                                             "lat": body.lat, "lon": body.lon, "type": "SOS"})
    return {"id": aid, "inboxes": len(paired)}


@router.post("/ack/{aid}")
def acknowledge(aid: str, request: Request, uid=Depends(current)):
    with transaction(request) as db:
        if not db.execute("""UPDATE inbox SET acknowledged=COALESCE(acknowledged,?)
            WHERE alert=? AND recipient=?""", (int(time.time()), aid, uid)).rowcount:
            raise HTTPException(404)
    return {"ok": True}


@router.post("/resolve/{aid}")
def resolve(aid: str, request: Request, uid=Depends(current)):
    with transaction(request) as db:
        if not db.execute("""UPDATE alerts SET resolved=COALESCE(resolved,?),lat=NULL,lon=NULL
            WHERE id=? AND sender=?""", (int(time.time()), aid, uid)).rowcount:
            raise HTTPException(404)
    return {"ok": True}


@router.get("/me")
def dashboard(request: Request, uid=Depends(current)):
    with transaction(request) as db:
        name = db.execute("SELECT name FROM users WHERE id=?", (uid,)).fetchone()[0]
        contacts = db.execute("""SELECT id,name,sender=? AS outgoing FROM contacts
            JOIN users ON users.id=CASE WHEN sender=? THEN recipient ELSE sender END
            WHERE sender=? OR recipient=? ORDER BY name""", (uid, uid, uid, uid))
        alerts = db.execute("""SELECT a.*,u.name,i.acknowledged,
            (SELECT count(*) FROM inbox WHERE alert=a.id AND acknowledged IS NOT NULL) AS replies
            FROM alerts a JOIN users u ON u.id=a.sender
            LEFT JOIN inbox i ON i.alert=a.id AND i.recipient=?
            WHERE (a.sender=? OR i.recipient=?) AND a.created>?
            ORDER BY a.created DESC""", (uid, uid, uid, int(time.time()) - 86400))
        return {"name": name, "id": uid, "dispatch": bool(destination(uid)),
                "contacts": [dict(c) for c in contacts], "alerts": [dict(a) for a in alerts]}

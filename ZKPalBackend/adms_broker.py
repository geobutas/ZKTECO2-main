"""
BarrierPal ADMS Broker
======================

Single-file ADMS Broker for the ZKTeco InBio260 Pro.

Purpose
-------
Acts as the ONLY server the panel communicates with.

Features
--------
- Implements the ADMS PUSH protocol
- Receives transactions
- Receives heartbeat/state
- Maintains command queue
- Optionally relays traffic to ZKBio CVAccess
- Provides REST API for development clients
- Built-in dashboard

Author:
BarrierPal
"""

from flask import (
    Flask,
    request,
    Response,
    jsonify,
    render_template_string,
)

from flask import send_file

import sqlite3
from pathlib import Path

import threading
import requests
import secrets
import random
import queue
import time
from datetime import datetime as dt, timedelta
from collections import deque


###########################################################################
# AUTO CALIBRATION
###########################################################################

import calendar

def calibrate_panel_clock(tx):

    global PANEL_TIME_OFFSET

    conn = sqlite3.connect(DATABASE)

    cur = conn.cursor()

    cur.execute("""

        SELECT panel_seconds

        FROM transactions

        WHERE log_index=?

        LIMIT 1

    """, (tx["index"],))

    row = cur.fetchone()

    conn.close()

    if row is None:
        return

    panel_seconds = row[0]

    if panel_seconds is None:
        return

    unix_time = int(
        dt.strptime(
            tx["timestamp"],
            "%Y-%m-%d %H:%M:%S"
        ).timestamp()
    )

    PANEL_TIME_OFFSET = unix_time - panel_seconds

    print()
    print("="*80)
    print("CLOCK CALIBRATION")
    print("="*80)
    print(f"Panel Seconds : {panel_seconds}")
    print(f"Unix Time     : {unix_time}")
    print(f"Offset        : {PANEL_TIME_OFFSET}")
    print(f"Epoch         : {dt.fromtimestamp(PANEL_TIME_OFFSET)}")
    print("="*80)

    print()

    print("="*80)

    print("CLOCK CALIBRATED")

    print("="*80)

    print()

    print("Sample conversions")

    conn = sqlite3.connect(DATABASE)

    cur = conn.cursor()

    cur.execute("""

    SELECT panel_seconds

    FROM transactions

    WHERE panel_seconds IS NOT NULL

    LIMIT 5

    """)

    for (sec,) in cur.fetchall():

        print(sec, "->", panel_seconds_to_dt(sec))

    conn.close()

    print(f"OFFSET = {PANEL_TIME_OFFSET}")

    print("="*80)


###########################################################################
# TIME_SECOND -> DATE/TIME CONVERSION
###########################################################################

PANEL_TIME_OFFSET = None


def panel_seconds_to_dt(panel_seconds):

    if PANEL_TIME_OFFSET is None:
        return ""

    return (
        dt.fromtimestamp(panel_seconds + PANEL_TIME_OFFSET)
        .strftime("%Y-%m-%d %H:%M:%S")
    )

###########################################################################
# CONFIGURATION
###########################################################################

LISTEN_HOST = "0.0.0.0"
LISTEN_PORT = 8091

ENABLE_RELAY = False

CVACCESS_HOST = "192.168.1.56"
CVACCESS_PORT = 8098

CVACCESS_URL = f"https://{CVACCESS_HOST}:{CVACCESS_PORT}"

REGISTRY_CODE = "HELLO1234567"

SERVER_NAME = "BarrierPal"

SERVER_VERSION = "1.0.0"

PUSH_VERSION = "3.0.1"

###########################################################################
# FLASK
###########################################################################

app = Flask(__name__)

###########################################################################
# SESSION
###########################################################################

SESSION_ID = (
    f"{random.getrandbits(64):016x}-"
    f"{random.getrandbits(32):08x}-"
    f"{random.getrandbits(32):08x}-"
    f"{random.getrandbits(64):016x}"
)

QR_KEY = secrets.token_hex(16)

###########################################################################
# PANEL STATE
###########################################################################

panel = {

    "serial": "",

    "online": False,

    "last_seen": None,

    "firmware": "",

    "device_name": "",

    "ip": "",

    "heartbeat": {},

}



###########################################################################
# HISTORY
###########################################################################

SEND_HISTORY = True

###########################################################################
# EVENTS
###########################################################################

events = deque(maxlen=500)

###########################################################################
# COMMAND QUEUE
###########################################################################

command_queue = deque()

next_command_id = 1

next_queue_id = 1

###########################################################################
# CONNECTED CLIENTS
###########################################################################

clients = {}

###########################################################################
# LOCK
###########################################################################

lock = threading.Lock()

###########################################################################
# ACTIVE COMMAND
###########################################################################

active_command = None

##############################################################################
# BROKER STATE
##############################################################################

from collections import deque

transactions = deque(maxlen=1000)

latest_state = {
    "time": "",
    "relay": "",
    "door": "",
    "alarm": "",
    "sensor": "",
}

panel_status = {
    "serial": "",
    "connected": False,
    "connected_since": None,
    "last_seen": None,
}

##############################################################################
# DATABASE
##############################################################################

DATABASE = Path("barrierpal.db")

def initialize_database():

    conn = sqlite3.connect(DATABASE)

    cur = conn.cursor()

    cur.execute("""
        CREATE TABLE IF NOT EXISTS transactions (

            id INTEGER PRIMARY KEY AUTOINCREMENT,

            timestamp TEXT,

            pin TEXT,

            card TEXT,

            door TEXT,

            event_code INTEGER,

            event_name TEXT,

            verify_code INTEGER,

            verify_name TEXT,

            direction TEXT,

            log_index INTEGER,

            received_at TEXT,

            panel_seconds INTEGER

        )
    """)

    cur.execute("""
        CREATE TABLE IF NOT EXISTS users (
            pin TEXT PRIMARY KEY,
            name TEXT,
            card_no TEXT,
            password TEXT,
            role INTEGER DEFAULT 0,
            created_at TEXT
        )
    """)

    conn.commit()

    conn.close()

def save_transaction(tx):

    conn = sqlite3.connect(DATABASE)

    cur = conn.cursor()

    #
    # Duplicate protection
    #

    cur.execute(

        """
        SELECT 1
        FROM transactions
        WHERE log_index=?
        LIMIT 1
        """,

        (tx["index"],)

    )

    if cur.fetchone():

        conn.close()

        return

    #
    # Insert
    #

    cur.execute(

        """
        INSERT INTO transactions (

            timestamp,
            pin,
            card,
            door,
            event_code,
            event_name,
            verify_code,
            verify_name,
            direction,
            log_index,
            received_at,
            panel_seconds

        )

        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)

        """,

        (

            tx["timestamp"],

            tx["pin"],

            tx["card"],

            tx["door"],

            tx["event"],

            tx["event_name"],

            tx["verify"],

            tx["verify_name"],

            tx["direction"],

            tx["index"],

            dt.now().strftime("%Y-%m-%d %H:%M:%S"),

            tx["panel_seconds"]

        )

    )

    conn.commit()

    conn.close()

###########################################################################
# LOGGING
###########################################################################

def banner():

    print()

    print("=" * 80)

    print("BarrierPal ADMS Broker")

    print(f"Listening : {LISTEN_HOST}:{LISTEN_PORT}")

    print(f"Relay     : {ENABLE_RELAY}")

    if ENABLE_RELAY:

        print(f"CVAccess  : {CVACCESS_URL}")

    print("=" * 80)


def log_request():

    print()

    print("=" * 80)

    print(dt.now().strftime("%Y-%m-%d %H:%M:%S"))

    print()

    print(request.method, request.full_path)

    body = request.get_data()

    if body:

        print()

        print(body.decode(errors="replace"))

    print()

    print("=" * 80)

    print()

    panel_status["last_seen"] = dt.now().strftime("%Y-%m-%d %H:%M:%S")

    print()

    print("=" * 80)


def update_last_seen(sn):

    with lock:

        panel["serial"] = sn

        panel["online"] = True

        panel["last_seen"] = dt.now().strftime("%H:%M:%S")

###########################################################################
# OPTIONAL RELAY
###########################################################################

def relay_request():

    """
    Forward the incoming request to CVAccess.

    Returns

        Flask Response

    or

        None
    """

    if not ENABLE_RELAY:

        return None

    try:

        url = CVACCESS_URL + request.full_path

        r = requests.request(

            method=request.method,

            url=url,

            headers={

                k: v

                for k, v in request.headers.items()

                if k.lower() != "host"

            },

            data=request.get_data(),

            timeout=10,

        )

        return Response(

            r.content,

            status=r.status_code,

            headers=dict(r.headers),

        )

    except Exception as e:

        print()

        print("Relay Error")

        print(e)

        return Response(

            "Relay Error",

            status=500,

        )

###########################################################################
# ADMS RESPONSES
###########################################################################

def response_options():

    payload = (
        "OK\n"
        "PushProtVer=3.1.1\n"
        "SupportPing=1"
    )

    return Response(
        payload,
        status=200,
        mimetype="text/plain",
    )


def response_registry():

    return Response(
        f"RegistryCode={REGISTRY_CODE}",
        status=200,
        mimetype="text/plain",
    )


def response_push():
    payload = "\n".join([
        f"ServerVersion={SERVER_VERSION}",
        f"ServerName={SERVER_NAME}",
        f"PushVersion={PUSH_VERSION}",
        "ErrorDelay=60",
        "RequestDelay=2",
        "TransTimes=00:00;14:00",
        "TransInterval=1",
        "TransTables=User\tTransaction",
        "Realtime=1",
        "SyncTime=60",   # <--- ADD THIS LINE
        f"SessionID={SESSION_ID}",
        "TimeoutSec=10",
        "QRCodeDecryptType=2",
        f"QRCodeDecryptKey={QR_KEY}",
    ])

    return Response(
        payload,
        status=200,
        mimetype="text/plain",
    )


def response_ok():

    return Response(
        "OK",
        status=200,
        mimetype="text/plain",
    )

###########################################################################
# ADMS ROUTER
###########################################################################

@app.route("/iclock/<path:path>", methods=["GET", "POST"])
def iclock(path):

    log_request()

    sn = request.args.get("SN", "")

    if sn:
        update_last_seen(sn)

    full = "/iclock/" + path

    #
    # STEP 1
    #

    if (
        full == "/iclock/cdata"
        and request.method == "GET"
        and request.args.get("options") == "all"
    ):
        # --- ADD THIS NEW BLOCK FOR TIME SYNC ---
        if request.args.get("type") == "time":
            
            now = dt.now()
            # Format timezone offset to match ZKTeco requirement (e.g., +08:00)
            tz_offset = time_module.strftime("%z") 
            tz_formatted = tz_offset[:3] + ":" + tz_offset[3:]
            time_str = now.strftime(f"%Y-%m-%dT%H:%M:%S{tz_formatted}")
            
            print(f"[TIME SYNC] Panel requested time. Replying with: Time={time_str}")
            return Response(f"Time={time_str}", status=200, mimetype="text/plain")
        # ----------------------------------------

        if request.args.get("options") == "all":
            print("REPLY")
            print("PushProtVer")
            return response_options()

    #
    # STEP 2
    #

    if full == "/iclock/registry":
        panel_status["serial"] = request.args.get("SN", "")
        panel_status["connected"] = True
        panel_status["connected_since"] = dt.now().strftime("%Y-%m-%d %H:%M:%S")
        panel_status["last_seen"] = panel_status["connected_since"]
        print("REPLY")
        print(f"RegistryCode={REGISTRY_CODE}")
        return response_registry()

    #
    # STEP 3
    #

    if full == "/iclock/push":

        print("REPLY")
        print("Push Configuration")

        return response_push()

    #
    # STEP 4
    #

    if full == "/iclock/getrequest":

        global SEND_HISTORY

        print("REPLY")
        print("OK")

        cmd = next_command()

        if cmd is not None:

            payload = build_push_command(cmd)

            print()

            print("=" * 80)

            print("SEND COMMAND")

            print("=" * 80)

            print(payload)

            print("=" * 80)

            return Response(

                payload,

                mimetype="text/plain",

            )

    if SEND_HISTORY:
        SEND_HISTORY = False
        return Response(
            "C:415:DATA QUERY "
            "tablename=ATTLOG,"
            "fielddesc=*,"
            "filter=*",
            mimetype="text/plain",
        )

        return Response("OK", mimetype="text/plain")

    #
    # STEP 5
    #

    if full == "/iclock/cdata":

        print("POST DATA")

        body = request.get_data(as_text=True)

        table = request.args.get("table", "")

        if table == "rtlog":

            parse_rtlog(body)

        elif table == "rtstate":

            parse_rtstate(body)


        else:

            print()

            print("UNKNOWN TABLE")

            print(table)

            print()

            print(body)

        return response_ok()

    #
    # STEP 6
    #

        if full == "/iclock/devicecmd":
            body = request.get_data(as_text=True)
            print()
            print("=" * 80)
            print("DEVICE COMMAND ACK")
            print("=" * 80)
            print(body)
            print("=" * 80)
            
            global active_command
            if active_command is not None:
                # Parse the return value to confirm success
                # Format from manual: ID=295&Return=0&CMD=DATA UPDATE
                if "Return=0" in body:
                    active_command["status"] = "DONE"
                    active_command["result"] = "SUCCESS"
                    print("-> Command executed successfully by panel.")
                else:
                    active_command["status"] = "FAILED"
                    active_command["result"] = body
                    print("-> Command failed or returned an error code.")
                
                active_command = None
                
            return response_ok()
    #
    # Unknown
    #

        #
    # UNKNOWN / FALLBACK & RELAY TO CVACCESS
    #
    if ENABLE_RELAY:
        try:
            # Forward the request to CVAccess
            cv_url = CVACCESS_URL + request.full_path
            r = requests.request(
                method=request.method,
                url=cv_url,
                headers={k: v for k, v in request.headers.items() if k.lower() != "host"},
                data=request.get_data(),
                timeout=5,
            )
            # Return CVAccess's response to the panel
            return Response(r.content, status=r.status_code, headers=dict(r.headers))
        except Exception as e:
            print(f"[RELAY WARNING] Failed to forward to CVAccess: {e}")
            

    return response_ok()

###########################################################################
# DICTIONARIES
###########################################################################

EVENT_NAMES = {

    0: "Normal Punch Open",

    8: "Remote Opening",

    20: "Too Short Punch Interval",

    63: "Door Locked",

    105: "Door Alarm",

    214: "Heartbeat",

    233: "Activate Lockdown",

    234: "Deactivate Lockdown",

}

VERIFY_NAMES = {

    1: "Fingerprint",

    4: "Card",

    200: "Other",

}

##############################################################################
# TRANSACTION FACTORY
##############################################################################

def make_transaction(
    *,
    timestamp="",
    panel_seconds=None,
    pin="",
    card="",
    door="",
    event_code=0,
    verify_code=0,
    index=0,
    direction="",
):

    return {

        "timestamp": timestamp,

        "panel_seconds": panel_seconds,

        "pin": str(pin),

        "card": str(card),

        "door": str(door),

        "event": int(event_code),

        "event_name": EVENT_NAMES.get(
            int(event_code),
            f"Unknown ({event_code})"
        ),

        "verify": int(verify_code),

        "verify_name": VERIFY_NAMES.get(
            int(verify_code),
            f"Unknown ({verify_code})"
        ),

        "direction": direction,

        "index": int(index),

    }

def update_historical_timestamps():

    if PANEL_TIME_OFFSET is None:
        return

    conn = sqlite3.connect(DATABASE)

    cur = conn.cursor()

    cur.execute("""

        SELECT
            id,
            panel_seconds

        FROM transactions

        WHERE panel_seconds IS NOT NULL

    """)

    rows = cur.fetchall()

    for rowid, seconds in rows:

        ts = panel_seconds_to_dt(seconds)

        cur.execute("""

        UPDATE transactions

        SET timestamp=?

        WHERE id=?

        """,(ts,rowid))

    conn.commit()

    conn.close()

###########################################################################
# PARSER
###########################################################################

import re


def parse_key_value(body):

    """
    Parses PUSH SDK key=value payloads while preserving spaces.

    Example

        time=2026-07-15 14:26:44 pin=921632 ...

    """

    fields = {}

    pattern = re.compile(r'(\w+)=(.*?)(?=\s+\w+=|$)', re.DOTALL)

    for m in pattern.finditer(body):

        key = m.group(1)

        value = m.group(2).strip()

        fields[key] = value

    return fields

def parse_rtlog(body):

    fields = parse_key_value(body)

    tx = make_transaction(

        timestamp=fields.get("time",""),

        panel_seconds=None,

        pin=fields.get("pin",""),

        card=fields.get("cardno",""),

        door=fields.get("eventaddr",""),

        event_code=int(fields.get("event",0)),

        verify_code=int(fields.get("verifytype",200)),

        index=int(fields.get("index",0)),

        direction=fields.get("inoutstatus","")

    )

    events.appendleft(tx)

    transactions.append(tx)

    save_transaction(tx)

    if PANEL_TIME_OFFSET is None:
        calibrate_panel_clock(tx)
        update_historical_timestamps()

    print()

    print("="*80)

    print("TRANSACTION")

    print("="*80)

    print(f"Time      : {tx['timestamp']}")

    print(f"PIN       : {tx['pin']}")

    print(f"Card      : {tx['card']}")

    print(f"Door      : {tx['door']}")

    print(f"Event     : {tx['event_name']}")

    print(f"Verify    : {tx['verify_name']}")

    print(f"Index     : {tx['index']}")

    print("="*80)



def parse_querydata(body):
    records = []
    for line in body.splitlines():
        line = line.strip()
        if not line:
            continue
            
        # Accept lines starting with "transaction", "ATTLOG", or containing "time_second"
        if not (line.startswith("transaction") or line.startswith("ATTLOG") or "time_second=" in line):
            continue
            
        fields = {}
        for token in line.split():
            if "=" in token:
                k, v = token.split("=", 1)
                fields[k] = v
                
        # Only process if we found a time_second or time field
        if "time_second" in fields or "time" in fields:
            tx = make_transaction(
                timestamp=fields.get("time", ""),
                panel_seconds=int(fields.get("time_second", 0)) if fields.get("time_second") else None,
                pin=fields.get("pin", ""),
                card=fields.get("cardno", ""),
                door=fields.get("doorid", fields.get("eventaddr", "")),
                event_code=int(fields.get("eventtype", fields.get("event", 0))),
                verify_code=int(fields.get("verified", fields.get("verifytype", 200))),
                index=int(fields.get("index", 0)),
                direction=fields.get("inoutstatus", "")
            )
            records.append(tx)
            print(tx["index"], tx["panel_seconds"], tx["event_name"])
            
    return records

def get_transactions(limit=100):

    conn = sqlite3.connect(DATABASE)

    conn.row_factory = sqlite3.Row

    cur = conn.cursor()

    cur.execute("""

        SELECT *

        FROM transactions

        ORDER BY id DESC

        LIMIT ?

    """, (limit,))

    rows = [dict(r) for r in cur.fetchall()]

    conn.close()

    return rows

def parse_rtstate(body):

    fields = parse_key_value(body)

    panel["heartbeat"] = fields

    print()

    print("=" * 80)

    print("HEARTBEAT")

    print("=" * 80)

    print(f"Time      : {fields.get('time')}")

    print(f"Relay     : {fields.get('relay')}")

    print(f"Door      : {fields.get('door')}")

    print(f"Alarm     : {fields.get('alarm')}")

    print(f"Sensor    : {fields.get('sensor')}")

    print("=" * 80)

    latest_state["time"] = fields.get("time", "")
    latest_state["relay"] = fields.get("relay", "")
    latest_state["door"] = fields.get("door", "")
    latest_state["alarm"] = fields.get("alarm", "")
    latest_state["sensor"] = fields.get("sensor", "")

    print("=" * 80)

###########################################################################
# COMMAND QUEUE
###########################################################################

next_queue_id = 1 # Add this near your other global variables

def enqueue_command(cmd_type, payload):
    global next_queue_id
    
    # Official ZKTeco PUSH Protocol Command IDs
    cmd_id_map = {
        "DATA UPDATE": 295,
        "DATA DELETE": 337,
        "DATA QUERY": 415,
        "CONTROL DEVICE": 221,
        "REBOOT": 6,
    }
    
    # Allow overriding the protocol ID if specified (e.g., "223:CONTROL DEVICE")
    if ":" in cmd_type:
        parts = cmd_type.split(":", 1)
        protocol_id = int(parts[0])
        command_name = parts[1]
    else:
        protocol_id = cmd_id_map.get(cmd_type, 999)
        command_name = cmd_type

    queue_id = next_queue_id
    next_queue_id += 1

    cmd = {
        "queue_id": queue_id,
        "protocol_id": protocol_id,
        "command": command_name,
        "payload": payload,
        "status": "QUEUED",
        "created": dt.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    command_queue.append(cmd)
    print()
    print("=" * 80)
    print("COMMAND QUEUED")
    print("=" * 80)
    print(f"Queue ID   : {queue_id}")
    print(f"Protocol ID: {protocol_id}")
    print(f"Command    : {command_name}")
    print(f"Payload    : {payload}")
    print("=" * 80)
    return cmd

def next_command():
    global active_command
    if active_command is not None:
        return active_command
    if not command_queue:
        return None
    active_command = command_queue.popleft()
    active_command["status"] = "SENT"
    return active_command

def build_push_command(cmd):
    # Format: C:<ProtocolID>:<CommandName> <Payload>
    # Example: C:295:DATA UPDATE user\tPIN=999\tName=Test
    return f"C:{cmd['protocol_id']}:{cmd['command']} {cmd['payload']}\r\n\r\n"



###########################################################################
# REST API
###########################################################################

@app.route("/api/queue")
def api_queue():

    return jsonify({

        "active": active_command,

        "queued": list(command_queue)

    })

@app.route("/api/command", methods=["POST"])
def api_command():

    data = request.json

    cmd = enqueue_command(

        data["command"],

        data["payload"]

    )

    return jsonify(cmd)


@app.route("/api/status")
def api_status():

    return jsonify({

        "serial": panel_status["serial"],

        "connected": panel_status["connected"],

        "connected_since": panel_status["connected_since"],

        "last_seen": panel_status["last_seen"],

        "queue": len(command_queue),

        "active": active_command is not None,

    })

@app.route("/api/events")
def api_events():
    # Accept 'limit' (default 100) and 'last_id' (the oldest ID the client already has)
    limit = request.args.get("limit", 100, type=int)
    last_id = request.args.get("last_id", type=int)
    
    conn = sqlite3.connect(DATABASE)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    
    if last_id:
        # Fetch records OLDER than the last_id the client currently has
        cur.execute("""
            SELECT * FROM transactions 
            WHERE id < ? 
            ORDER BY id DESC 
            LIMIT ?
        """, (last_id, limit))
    else:
        # Initial load: Fetch the most recent records
        cur.execute("""
            SELECT * FROM transactions 
            ORDER BY id DESC 
            LIMIT ?
        """, (limit,))
        
    rows = [dict(r) for r in cur.fetchall()]
    conn.close()
    
    # Return the data AND the lowest ID in this batch so the client knows what to request next
    lowest_id = rows[-1]["id"] if rows else None
    return jsonify({
        "data": rows,
        "next_last_id": lowest_id,
        "count": len(rows)
    })

@app.route("/api/commands")
def api_commands():

    return jsonify({

        "active": active_command,

        "queued": list(command_queue)

    })

@app.route("/api/state")
def api_state():
    return jsonify(latest_state)

@app.route("/api/database")
def api_database():

    return send_file(

        DATABASE,

        as_attachment=True,

        download_name="barrierpal.db"

    )

@app.route("/api/database/info")
def database_info():

    conn = sqlite3.connect(DATABASE)

    cur = conn.cursor()

    cur.execute("SELECT COUNT(*) FROM transactions")

    total = cur.fetchone()[0]

    conn.close()

    return jsonify({

        "transactions": total,

        "database": str(DATABASE)

    })

@app.route("/iclock/querydata", methods=["POST"])
def querydata():

    print("="*80)

    print("QUERYDATA")

    print("="*80)

    body = request.get_data(as_text=True)

    records = parse_querydata(body)

    print()

    print("="*80)

    print(f"HISTORICAL RECORDS : {len(records)}")

    print("="*80)

    inserted = 0

    for tx in records:

        before = sqlite3.connect(DATABASE).execute(
            "SELECT COUNT(*) FROM transactions"
        ).fetchone()[0]

        save_transaction(tx)

        after = sqlite3.connect(DATABASE).execute(
            "SELECT COUNT(*) FROM transactions"
        ).fetchone()[0]

        if after > before:

            inserted += 1

    print()

    print("="*80)

    print(f"INSERTED : {inserted}")

    print("="*80)

    return Response("OK", mimetype="text/plain")

@app.route("/api/users", methods=["POST"])
def api_add_user():
    data = request.json or {}
    pin = str(data.get("pin", "")).strip()
    name = data.get("name", "")
    card = str(data.get("card", "")).strip()
    password = str(data.get("password", "")).strip()
    
    if not pin:
        return jsonify({"error": "PIN is required"}), 400

    # 1. Save to Broker's local database
    conn = sqlite3.connect(DATABASE)
    cur = conn.cursor()
    cur.execute("""
        INSERT OR REPLACE INTO users (pin, name, card_no, password, role, created_at)
        VALUES (?, ?, ?, ?, 0, ?)
    """, (pin, name, card, password, dt.now().strftime("%Y-%m-%d %H:%M:%S")))
    conn.commit()
    conn.close()

    # 2. Enqueue ADMS Command
    # Manual specifies: C:295:DATA UPDATE <table>\t<field1>=<value1>\t<field2>=<value2>
    payload = f"user\tPIN={pin}\tName={name}\tCard={card}\tPassword={password}\tPrivilege=0"
    
    cmd = enqueue_command("DATA UPDATE", payload)
    
    return jsonify({
        "status": "success",
        "message": f"User {pin} queued for enrollment",
        "queue_id": cmd["queue_id"],
        "protocol_id": cmd["protocol_id"]
    })

@app.route("/api/openDoor", methods=["POST"])
def api_open_door():
    data = request.json or {}
    door_id = int(data.get("door", 1))
    duration = int(data.get("duration", 5))
    
    bb = f"{door_id:02d}"
    ee = f"{duration:02X}"
    payload = f"01{bb}0100{ee}"
    
    # 221 is the official protocol ID for Output Control
    cmd = enqueue_command("221:CONTROL DEVICE", payload)
    return jsonify({"status": "queued", "queue_id": cmd["queue_id"], "protocol_id": 221})

@app.route("/api/restart", methods=["POST"])
def api_restart():
    # 223 is the official protocol ID for Restart Device
    cmd = enqueue_command("223:CONTROL DEVICE", "0300000000")
    return jsonify({"status": "queued", "queue_id": cmd["queue_id"], "protocol_id": 223})

@app.route("/api/syncUsers", methods=["POST"])
def api_sync_users():
    # 415 is the official protocol ID for DATA QUERY
    payload = "tablename=user,fielddesc=*,filter=*"
    cmd = enqueue_command("415:DATA QUERY", payload)
    return jsonify({
        "status": "queued", 
        "message": "User sync initiated.",
        "queue_id": cmd["queue_id"],
        "protocol_id": 415
    })

if __name__ == "__main__":
    banner()
    initialize_database()
    # CHANGE THIS LINE:
    app.run(
        host=LISTEN_HOST,
        port=LISTEN_PORT,
        debug=False,
        #ssl_context='adhoc' # <--- ADD THIS LINE
    )
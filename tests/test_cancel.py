#!/usr/bin/env python3
"""Esc-to-cancel test: Esc (or a tap on the LISTENING / GOT IT banner) throws a recording away. Silent: fake TUI, no
model, no speakers, no real tmux.

Needs the fake-TUI test server:  FAKE_TUI=1 venv/bin/python tests/testsrv.py server/server.py 8792
  venv/bin/python tests/test_cancel.py [port]

Checks POST /ptt/cancel (dry run, idle 409, while recording, while the mic is still opening, while transcribing), the
transcript veto (kind junk -> hook answers [SILENT], no model call), the quiet /voice_junk follow-up, that chat
platforms are never vetoed, that a fresh Space clears the veto, and that a later wake-word recording is not killed.
"""
import json
import sys
import time
import urllib.error
import urllib.request

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8792
BASE = f"http://127.0.0.1:{PORT}"
FAILS = []


def call(path, body=None):
    req = urllib.request.Request(BASE + path, json.dumps(body).encode() if body is not None else None,
                                 {"Content-Type": "application/json"}, method="POST" if body is not None else "GET")
    try:
        r = urllib.request.urlopen(req, timeout=5)
        return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def check(name, cond, detail=""):
    print(("PASS  " if cond else "FAIL  ") + name + (f"   [{detail}]" if not cond else ""))
    if not cond:
        FAILS.append(name)


def keys():
    return call("/_keys")[1]


def nkeys():
    return sum(1 for k in keys()["keys"] if k.endswith("C-b"))


def rec():
    return keys()["rec"]


def h():
    return call("/health")[1]


def reset():
    call("/stop", {})
    call("/voice_state", {"state": "done", "session_id": "local-test"})   # ends any test voice turn
    call("/voice_state", {"state": "idle"})
    if rec():
        call("/_rec", {"rec": False})
    time.sleep(0.8)


time.sleep(0.5)
call("/event", {"ptt": True})
x = h()
check("health: ptt on, tui seen, has ptt_cancel", x["ptt"] and x["tui"]["seen"] and "ptt_cancel" in x, (x.get("tui"), x.get("ptt")))
reset()
c, j = call("/ptt/cancel?dry=1", {})
check("idle: dry cancel -> nothing", j.get("would") == "nothing", j)
k0 = nkeys()
c, j = call("/ptt/cancel", {})
check("idle: cancel -> 409 nothing, no key", c == 409 and nkeys() == k0, (c, j))

# 1. normal: Space, recording, Esc
k0 = nkeys()
c, j = call("/ptt", {})
check("Space: start", j.get("action") == "start" and nkeys() == k0 + 1, (c, j))
time.sleep(1.0)
x = h()
check("recording: REC on + LISTENING", x["tui"]["rec"] and x["voice"]["state"] == "listening", (x["tui"], x["voice"]["state"]))
check("dry: Space would stop, Esc would cancel", call("/ptt?dry=1", {})[1].get("would") == "stop"
      and call("/ptt/cancel?dry=1", {})[1].get("would") == "cancel")
junk0 = x["junk"]["count"]
c, j = call("/ptt/cancel", {})
check("Esc: action cancel, Ctrl-B sent (rec off)", c == 200 and j.get("action") == "cancel" and j.get("rec") is True
      and nkeys() == k0 + 2 and not rec(), (c, j))
time.sleep(0.8)
x = h()
check("after Esc: CANCELED banner, disarmed, veto pending", x["voice"]["state"] == "stopped"
      and "CANCELED" in x["voice"]["note"] and x["armed_for"] == 0 and x["ptt_cancel"]["pending"],
      (x["voice"], x["armed_for"], x["ptt_cancel"]))
check("after Esc: REC off seen, no GOT IT/transcribing", not x["tui"]["rec"] and x["voice"]["state"] != "transcribing")
c, j = call("/activity", {"agent": "alfred", "status": "thinking", "label": "HEARD YOU"})   # hook pre_transcription
check("pre_transcription HEARD YOU ignored", j.get("ignored") == "cancelled recording", j)
# hook pre_llm_call for the cancelled clip's transcript (real-sounding words, so only the veto can stop it)
c, j = call("/voice_turn", {"agent": "alfred", "session_id": "local-test", "platform": "tui", "text": "what's the weather tomorrow", "marker": True})
check("transcript turn VETOED: kind junk + cancelled (hook -> [SILENT], no model call)", j.get("kind") == "junk" and j.get("cancelled"), j)
c, j2 = call("/voice_junk", {"agent": "alfred", "session_id": "local-test", "text": "what's the weather tomorrow"})   # hook _junk_block
x = h()
check("hook /voice_junk stays quiet (no DIDN'T CATCH THAT, junk count unchanged)", j2.get("cancelled") and x["voice"]["state"] == "stopped"
      and x["junk"]["count"] == junk0, (j2, x["voice"]["state"], x["junk"]))
check("no voice turn running", not x["voice"].get("turn"), x["voice"].get("turn"))
c, j = call("/voice_turn", {"agent": "alfred", "session_id": "local-test", "platform": "tui", "text": "second thing", "marker": True})
check("veto is one-shot (next voice turn is real)", j.get("kind") == "voice", j)
reset()
time.sleep(3.2)
x = h()
check("banner back to idle", x["voice"]["state"] == "idle", x["voice"]["state"])

# 2. Esc while the mic is still opening (REC not seen by the poll yet) -> the REC edge turns the late REC off again
call("/_rec", {"rec": False})
k0 = nkeys()
call("/ptt", {})
c, j = call("/ptt/cancel", {})
# the fake TUI flips REC instantly on Ctrl-B, so the server may or may not have seen it yet (0.2 s poll)
check("early Esc: cancel accepted", j.get("action") == "cancel", j)
time.sleep(1.5)
x = h()
check("early Esc: recording ends up off", not rec() and not x["tui"]["rec"] and nkeys() == k0 + 2, (keys(), x["tui"]))
check("early Esc: banner CANCELED, veto pending", x["voice"]["state"] == "stopped" and x["ptt_cancel"]["pending"], (x["voice"], x["ptt_cancel"]))
c, j = call("/voice_turn", {"agent": "alfred", "session_id": "local-test", "platform": "tui", "text": "(inaudible) uh", "marker": True})
check("early Esc: transcript vetoed", j.get("kind") == "junk" and j.get("cancelled"), j)
reset()

# 3. Esc during GOT IT (transcribing)
call("/ptt", {}); time.sleep(1.0); call("/ptt", {}); time.sleep(0.8)
x = h()
check("second Space -> transcribing", x["voice"]["state"] == "transcribing", x["voice"]["state"])
k0 = nkeys()
c, j = call("/ptt/cancel", {})
check("Esc while transcribing: cancel, no extra key", j.get("action") == "cancel" and nkeys() == k0, j)
c, j = call("/voice_turn", {"agent": "alfred", "session_id": "local-test", "platform": "tui", "text": "turn off the lights", "marker": True})
check("transcribing Esc: transcript vetoed", j.get("kind") == "junk" and j.get("cancelled"), j)
reset()

# 4. chat platforms are never vetoed; a fresh Space clears the veto
call("/ptt", {}); time.sleep(1.0); call("/ptt/cancel", {}); time.sleep(0.6)
c, j = call("/voice_turn", {"agent": "alfred", "session_id": "chat-1", "platform": "telegram", "text": "hello from chat"})
check("chat turn during veto window: not touched", not j.get("cancelled") and j.get("kind") != "junk", j)
check("veto still pending after the chat turn", h()["ptt_cancel"]["pending"])
time.sleep(2.6)
call("/ptt", {})
x = h()
check("fresh Space clears the veto", not x["ptt_cancel"]["pending"], x["ptt_cancel"])
time.sleep(1.0); call("/ptt", {}); time.sleep(0.8)
c, j = call("/voice_turn", {"agent": "alfred", "session_id": "local-test", "platform": "tui", "text": "what time is it", "marker": True})
check("fresh ask after a cancel is a real voice turn", j.get("kind") == "voice", j)
reset()

# 5. a new recording (wake word / hand key) > 3 s after Esc clears the veto instead of being killed
call("/ptt", {}); time.sleep(1.0); call("/ptt/cancel", {}); time.sleep(3.3)
k0 = nkeys()
call("/_rec", {"rec": True})            # REC appears without /ptt (the wake daemon's Ctrl-B)
time.sleep(1.0)
x = h()
check("new REC later: not killed, veto cleared, LISTENING", nkeys() == k0 and x["tui"]["rec"] and not x["ptt_cancel"]["pending"]
      and x["voice"]["state"] == "listening", (x["tui"], x["ptt_cancel"], x["voice"]["state"]))
reset()
call("/event", {"ptt": False})

print("\nSUMMARY: %d FAIL" % len(FAILS) if FAILS else "\nSUMMARY: all cancel checks passed")
sys.exit(1 if FAILS else 0)

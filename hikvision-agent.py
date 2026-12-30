import json
import time
import xml.etree.ElementTree as ET
from email.message import Message
from pathlib import Path

import requests
from requests.auth import HTTPDigestAuth

ROOT = Path(__file__).resolve().parent
CONFIG = ROOT / "hikvision-agent.env"


def load_config():
    if not CONFIG.exists():
        raise SystemExit("Missing hikvision-agent.env. Copy hikvision-agent.env.example and fill in its values.")
    values = {}
    for raw in CONFIG.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    required = ["HIKVISION_URL", "HIKVISION_USERNAME", "HIKVISION_PASSWORD",
                "HIKVISION_DEVICE_ID", "SUPABASE_FUNCTION_URL", "HIKVISION_AGENT_TOKEN"]
    missing = [key for key in required if not values.get(key)]
    if missing:
        raise SystemExit("Missing config values: " + ", ".join(missing))
    return values


def local_name(tag):
    return tag.rsplit("}", 1)[-1]


def xml_to_value(element):
    children = list(element)
    if not children:
        return (element.text or "").strip()
    result = {}
    for child in children:
        key = local_name(child.tag)
        value = xml_to_value(child)
        if key in result:
            if not isinstance(result[key], list):
                result[key] = [result[key]]
            result[key].append(value)
        else:
            result[key] = value
    return result


def parse_event(payload):
    payload = payload.strip().lstrip(b"\xef\xbb\xbf")
    if not payload:
        return None
    if payload.startswith(b"{"):
        try:
            return json.loads(payload.decode("utf-8", errors="replace"))
        except json.JSONDecodeError:
            return None
    try:
        return xml_to_value(ET.fromstring(payload))
    except ET.ParseError:
        return None


def iter_multipart_parts(response):
    message = Message()
    message["content-type"] = response.headers.get("Content-Type", "")
    boundary = message.get_param("boundary")
    if not boundary:
        raise RuntimeError("Hikvision stream did not return a multipart boundary: " + response.headers.get("Content-Type", ""))
    marker = ("--" + boundary).encode("ascii")
    buffer = b""
    for chunk in response.iter_content(chunk_size=8192):
        if not chunk:
            continue
        buffer += chunk
        while True:
            start = buffer.find(marker)
            if start < 0:
                buffer = buffer[-len(marker):]
                break
            next_start = buffer.find(marker, start + len(marker))
            if next_start < 0:
                if start > 0:
                    buffer = buffer[start:]
                break
            part = buffer[start + len(marker):next_start].strip(b"\r\n-")
            buffer = buffer[next_start:]
            separator = part.find(b"\r\n\r\n")
            if separator < 0:
                continue
            body = part[separator + 4:].strip(b"\r\n")
            if body:
                yield body


def send_event(config, event):
    acs = event.get("AccessControllerEvent") or event.get("accessControllerEvent") or {}
    if event.get("eventType") != "AccessControllerEvent" or not isinstance(acs, dict):
        return
    employee_no_string = str(acs.get("employeeNoString") or "").strip()
    employee_no_legacy = str(acs.get("employeeNo") or "").strip()
    employee_no = employee_no_string or employee_no_legacy
    status = str(acs.get("attendanceStatus") or "").strip()
    identity_fields = {
        key: value for key, value in acs.items()
        if any(term in key.lower() for term in ("employee", "user", "card", "person"))
    }
    print("Hikvision identity diagnostic:", json.dumps({
        "employeeNoString": employee_no_string or None,
        "employeeNo": employee_no_legacy or None,
        "employeeNoSource": "employeeNoString" if employee_no_string else "employeeNo",
        "attendanceStatus": status or None,
        "eventTime": event.get("dateTime") or acs.get("time"),
        "identityFields": identity_fields
    }, ensure_ascii=False))
    if not employee_no:
        print("Access event received without employee number; skipped.")
        return
    response = requests.post(
        config["SUPABASE_FUNCTION_URL"],
        json={"device_id": config["HIKVISION_DEVICE_ID"], "event": event},
        headers={"x-agent-token": config["HIKVISION_AGENT_TOKEN"]},
        timeout=20,
    )
    print(f"Event: employee={employee_no}, status={status or 'not provided'}, server={response.status_code}")
    try:
        result = response.json()
        if result.get("mapped") is False or not response.ok:
            print("Server response:", json.dumps(result, ensure_ascii=False))
    except ValueError:
        if not response.ok:
            print("Server response:", response.text[:500])


def main():
    config = load_config()
    stream_url = config["HIKVISION_URL"].rstrip("/") + "/ISAPI/Event/notification/alertStream"
    auth = HTTPDigestAuth(config["HIKVISION_USERNAME"], config["HIKVISION_PASSWORD"])
    session = requests.Session()
    print("Hikvision attendance agent started. Press Ctrl+C to stop.")
    while True:
        try:
            with session.get(stream_url, auth=auth, stream=True, timeout=(10, 90)) as response:
                response.raise_for_status()
                print("Connected to Hikvision event stream.")
                for part in iter_multipart_parts(response):
                    event = parse_event(part)
                    if event:
                        send_event(config, event)
        except KeyboardInterrupt:
            print("\nAgent stopped.")
            return
        except requests.RequestException as error:
            print("Connection error:", error)
        except Exception as error:
            print("Agent error:", error)
        print("Reconnecting in 5 seconds...")
        time.sleep(5)


if __name__ == "__main__":
    main()

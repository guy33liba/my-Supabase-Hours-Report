import { createClient } from "npm:@supabase/supabase-js@2";

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const safeEqual = (left: string, right: string) => {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  return diff === 0;
};

Deno.serve(async (req: Request) => {
  let adminClient: ReturnType<typeof createClient> | null = null;
  let loggedEventId: number | string | null = null;
  let stage = "request";
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });
  const expectedToken = Deno.env.get("HIKVISION_AGENT_TOKEN") ?? "";
  const suppliedToken = req.headers.get("x-agent-token") ?? "";
  if (!expectedToken || !safeEqual(suppliedToken, expectedToken)) return json(401, { error: "Unauthorized" });

  try {
    stage = "parse_request";
    const body = await req.json();
    const deviceId = String(body.device_id ?? "").trim();
    const event = body.event ?? {};
    const acs = event.AccessControllerEvent ?? event.accessControllerEvent ?? {};
    const eventType = String(event.eventType ?? "");
    const employeeNo = String(acs.employeeNoString ?? acs.employeeNo ?? "").trim();
    let status = String(acs.attendanceStatus ?? "");
    const minorEvent = Number(acs.subEventType ?? acs.minor ?? 0);
    const eventTime = String(event.dateTime ?? acs.time ?? "");
    const serial = String(acs.serialNo ?? event.serialNo ?? "").trim();

    if (!deviceId || eventType !== "AccessControllerEvent" || !employeeNo || !eventTime) {
      return json(400, { error: "Missing device, employee, event type, or event time." });
    }
    const parsedTime = new Date(eventTime);
    if (!Number.isFinite(parsedTime.getTime())) return json(400, { error: "Invalid event time." });
    const eventId = serial || await (async () => {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(event)));
      return Array.from(new Uint8Array(digest)).map((value) => value.toString(16).padStart(2, "0")).join("");
    })();
    const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? secretKeys.default;
    if (!serviceKey) throw new Error("Supabase server key is unavailable.");
    adminClient = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const admin = adminClient;

    stage = "lookup_employee_mapping";
    const { data: mapping, error: mapError } = await admin.from("access_device_employee_map")
      .select("employee_id").eq("employee_no", employeeNo).maybeSingle();
    if (mapError) throw mapError;
    stage = "insert_event_log";
    const { data: insertedEvent, error: eventError } = await admin.from("access_device_events").insert({
      device_id: deviceId, event_id: eventId, employee_no: employeeNo,
      employee_id: mapping?.employee_id ?? null, attendance_status: status || null,
      event_time: parsedTime.toISOString(), result: "processing",
      details: { majorEventType: acs.majorEventType ?? acs.major ?? null, subEventType: acs.subEventType ?? acs.minor ?? null, currentVerifyMode: acs.currentVerifyMode ?? null, rawEventType: eventType }
    }).select("id").single();
    if (eventError?.code === "23505") return json(200, { accepted: true, duplicate: true });
    if (eventError) throw eventError;
    loggedEventId = insertedEvent.id;
    stage = "load_employee_profile";
    const fail = async (message: string) => {
      await admin.from("access_device_events").update({ result: "failed", details: { error: message } }).eq("id", insertedEvent.id);
      return json(409, { error: message });
    };
    if (mapError) throw mapError;
    if (!mapping) {
      await admin.from("access_device_events").update({ result: "unmapped_employee" }).eq("id", insertedEvent.id);
      return json(202, { accepted: true, mapped: false, employee_no: employeeNo });
    }
    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("id,is_active").eq("id", mapping.employee_id).maybeSingle();
    if (profileError) throw profileError;
    if (!profile || profile.is_active === false) {
      await admin.from("access_device_events").update({ result: "inactive_employee" }).eq("id", insertedEvent.id);
      return json(202, { accepted: true, mapped: false, reason: "Employee inactive or missing" });
    }
    stage = "find_daily_attendance";
    const dayFormatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit"
    });
    const localDate = dayFormatter.format(parsedTime);
    const [year, month, day] = localDate.split("-").map(Number);
    const offsetParts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Jerusalem", timeZoneName: "longOffset", hour: "2-digit"
    }).formatToParts(parsedTime);
    const offsetText = offsetParts.find((part) => part.type === "timeZoneName")?.value ?? "GMT+02:00";
    const offsetMatch = offsetText.match(/GMT([+-])(\\d{2}):(\\d{2})/);
    const offsetMinutes = offsetMatch
      ? (offsetMatch[1] === "+" ? 1 : -1) * (Number(offsetMatch[2]) * 60 + Number(offsetMatch[3]))
      : 120;
    const dayStart = new Date(Date.UTC(year, month - 1, day) - offsetMinutes * 60_000);
    const nextDayStart = new Date(dayStart.getTime() + 24 * 60 * 60_000);
    const { data: dailyRows, error: dailyError } = await admin.from("attendance")
      .select("id,clock_in,clock_out,breaks,on_break")
      .eq("employee_id", mapping.employee_id)
      .gte("clock_in", dayStart.toISOString())
      .lt("clock_in", nextDayStart.toISOString())
      .order("clock_in", { ascending: false }).limit(2);
    if (dailyError) throw dailyError;
    const dailyShift = dailyRows?.[0] ?? null;
    const openShift = dailyShift && !dailyShift.clock_out ? dailyShift : null;

    let statusSource = "device";
    if (!status && minorEvent === 104) {
      if (!dailyShift) status = "checkIn";
      else if (openShift) status = "checkOut";
      else {
        await admin.from("access_device_events").update({ result: "ignored_daily_limit" }).eq("id", insertedEvent.id);
        return json(202, { accepted: true, ignored: true, reason: "Daily entry and exit already recorded." });
      }
      statusSource = "daily_sequence_104";
    }
    if (!["checkIn", "checkOut", "breakOut", "breakIn"].includes(status)) {
      await admin.from("access_device_events").update({
        result: "ignored_unsupported_status",
        details: { ...((insertedEvent as any).details ?? {}), statusSource, minorEvent }
      }).eq("id", insertedEvent.id);
      return json(202, { accepted: true, ignored: true, reason: "Unsupported attendanceStatus", attendance_status: status || null, minorEvent });
    }
    if (status === "checkIn" && dailyShift) {
      if (openShift) {
        // The terminal reports checkIn for every successful recognition.
        // Treat the next recognition as the employee's daily check-out.
        status = "checkOut";
        statusSource = "daily_sequence_repeated_checkIn";
      } else {
        await admin.from("access_device_events").update({ result: "ignored_daily_limit" }).eq("id", insertedEvent.id);
        return json(202, { accepted: true, ignored: true, reason: "Daily entry and exit already recorded." });
      }
    }
    if (status === "checkOut" && !openShift) {
      await admin.from("access_device_events").update({ result: "ignored_daily_limit" }).eq("id", insertedEvent.id);
      return json(202, { accepted: true, ignored: true, reason: "No open daily shift to check out." });
    }
    await admin.from("access_device_events").update({
      attendance_status: status,
      details: { ...((insertedEvent as any).details ?? {}), statusSource, minorEvent }
    }).eq("id", insertedEvent.id);

    stage = "apply_attendance_" + status;
    if (status === "checkIn") {
      if (openShift) {
        await admin.from("access_device_events").update({ result: "existing_open_shift" }).eq("id", insertedEvent.id);
        return json(200, { accepted: true, result: "existing_open_shift" });
      }
      const { error } = await admin.from("attendance").insert({
        employee_id: mapping.employee_id, clock_in: parsedTime.toISOString(),
        breaks: [], on_break: false, notes: "דיווח אוטומטי מאינטרקום Hikvision"
      });
      if (error) return await fail(error.message);
    } else {
      if (!openShift) return await fail("No open shift exists for this employee.");
      if (status === "checkOut") {
        const { error } = await admin.from("attendance").update({
          clock_out: parsedTime.toISOString(), on_break: false
        }).eq("id", openShift.id);
        if (error) return await fail(error.message);
      } else {
        const breaks = Array.isArray(openShift.breaks) ? [...openShift.breaks] : [];
        if (status === "breakOut") {
          if (openShift.on_break) return await fail("Employee is already on break.");
          breaks.push({ start: parsedTime.toISOString(), end: null });
        } else {
          const lastBreak = breaks[breaks.length - 1];
          if (!openShift.on_break || !lastBreak || lastBreak.end) return await fail("No open break exists.");
          breaks[breaks.length - 1] = { ...lastBreak, end: parsedTime.toISOString() };
        }
        const { error } = await admin.from("attendance").update({ breaks, on_break: status === "breakOut" }).eq("id", openShift.id);
        if (error) return await fail(error.message);
      }
    }
    await admin.from("access_device_events").update({ result: "processed" }).eq("id", insertedEvent.id);
    return json(200, { accepted: true, result: "processed", employee_no: employeeNo, attendance_status: status });
  } catch (error) {
    const message = error instanceof Error ? error.message : JSON.stringify(error);
    console.error("Hikvision attendance processing failed", { stage, message, error });
    if (adminClient && loggedEventId !== null) {
      await adminClient.from("access_device_events")
        .update({ result: "failed", details: { error: message, stage } })
        .eq("id", loggedEventId);
    }
    return json(500, { error: message, stage });
  }
});
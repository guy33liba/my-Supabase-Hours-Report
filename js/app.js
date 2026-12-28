import { supabase } from "./supabase.js";

const state = { user: null, profile: null, attendance: [], activeShift: null, employees: [], leaveRequests: [], leaveBalance: null, currentView: "dashboard" };
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const dateOptions = { day: "numeric", month: "long", year: "numeric" };
const localDateKey = (date = new Date()) => { const y = date.getFullYear(); const m = String(date.getMonth() + 1).padStart(2, "0"); const d = String(date.getDate()).padStart(2, "0"); return `${y}-${m}-${d}`; };
const today = () => localDateKey();
const monthValue = () => localDateKey().slice(0, 7);
const formatDate = (value) => value ? new Date(value + "T12:00:00").toLocaleDateString("he-IL", dateOptions) : "—";
const formatTime = (value) => value ? new Date(value).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" }) : "—";
const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const hoursBetween = (start, end) => Math.max(0, (new Date(end || Date.now()) - new Date(start)) / 3600000);
const durationText = (hours) => `${Math.floor(hours)}:${String(Math.round((hours % 1) * 60)).padStart(2, "0")}`;
const breakDuration = (breaks = []) => breaks.reduce((sum, item) => sum + (item.end ? hoursBetween(item.start, item.end) : 0), 0);
const netHours = (row) => { const totalBreaks = (row.breaks || []).reduce((sum, item) => { const end = item.end || (row.on_break && !row.clock_out ? new Date().toISOString() : null); return sum + (end ? hoursBetween(item.start, end) : 0); }, 0); return Math.max(0, hoursBetween(row.clock_in, row.clock_out) - totalBreaks); };
const notify = (message) => {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  window.setTimeout(() => toast.classList.remove("show"), 3000);
};
const setMessage = (selector, message = "") => { $(selector).textContent = message; };
const setConnection = (online, message) => {
  $("#connection-status").textContent = message;
  $(".connection-dot").classList.toggle("online", online);
};
const setBusy = (button, busy, label) => {
  button.disabled = busy;
  if (label) button.textContent = label;
};

function showAuth(message = "") {
  document.body.classList.remove("is-authenticated");
  $("#auth-view").classList.remove("hidden");
  $("#app-view").classList.add("hidden");
  $("#sign-out-button").classList.add("hidden");
  setMessage("#auth-message", message);
}
function showApp() {
  document.body.classList.add("is-authenticated");
  $("#auth-view").classList.add("hidden");
  $("#app-view").classList.remove("hidden");
  $("#sign-out-button").classList.remove("hidden");
}
function updateProfile() {
  const name = state.profile?.full_name || state.user?.email?.split("@")[0] || "משתמש";
  const manager = state.profile?.role === "manager";
  $("#user-name").textContent = name;
  $("#welcome-name").textContent = name;
  $("#user-avatar").textContent = name.trim().charAt(0) || "ע";
  $("#user-role").textContent = manager ? "מנהל" : "עובד";
  document.querySelectorAll(".manager-only").forEach((item) => item.classList.toggle("hidden", !manager));
  $("#my-profile-form").elements.full_name.value = state.profile?.full_name || "";
  $("#profile-email").value = state.user?.email || "";
  $("#profile-role").value = manager ? "מנהל" : "עובד";
}

function switchView(view) {
  const managerOnlyViews = ["employees", "reports"];
  if (managerOnlyViews.includes(view) && state.profile?.role !== "manager") {
    view = "dashboard";
    notify("העמוד הזה זמין למנהלים בלבד.");
  }
  const allowedViews = ["dashboard", "attendance", "leave", "profile", "employees", "reports"];
  if (!allowedViews.includes(view)) view = "dashboard";
  state.currentView = view;
  $$(".view").forEach((section) => section.classList.toggle("active", section.id === `view-${view}`));
  $$(".nav-link").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  const titles = { dashboard: state.profile?.role === "manager" ? "סקירה כללית" : "הדיווח שלי", attendance: "דיווחי שעות", employees: "עובדים", reports: "דוחות", leave: "חופשות ומחלות", profile: "הפרופיל שלי" };
  $("#page-title").textContent = titles[view] || titles.dashboard;
  if (view === "attendance") {
    renderAttendance();
    if (state.profile?.role === "manager") void loadManualAttendanceEmployees();
  }
  if (view === "employees") loadEmployees();
  if (view === "reports") loadReports();
  if (view === "leave") loadLeaveData();
  if (view === "profile") renderMyProfile();
}
function renderClock() {
  const now = new Date();
  $("#clock-display").textContent = now.toLocaleTimeString("he-IL");
  $("#clock-date").textContent = now.toLocaleDateString("he-IL", { weekday: "long", ...dateOptions });
  $("#today-label").textContent = now.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" });
  $("#date-chip").textContent = now.toLocaleDateString("he-IL", { day: "numeric", month: "long", year: "numeric" });
}
function renderShiftControls() {
  const active = state.activeShift;
  $("#clock-in-button").classList.toggle("hidden", Boolean(active));
  $("#clock-out-button").classList.toggle("hidden", !active || Boolean(active.on_break));
  $("#break-start-button").classList.toggle("hidden", !active || Boolean(active.on_break));
  $("#break-end-button").classList.toggle("hidden", !active || !active.on_break);
  $("#today-state").textContent = !active ? "אין משמרת פעילה" : active.on_break ? "בהפסקה" : "משמרת פעילה";
}
function renderRows(target, rows) {
  const body = $(target);
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty-state">לא נמצאו דיווחים בתקופה זו.</td></tr>';
    return;
  }
  body.innerHTML = rows.map((row) => `<tr>
    <td>${formatDate(row.clock_in.slice(0, 10))}</td>
    <td>${formatTime(row.clock_in)}</td><td>${formatTime(row.clock_out)}</td>
    <td>${durationText(breakDuration(row.breaks))}</td><td><strong>${durationText(netHours(row))}</strong></td>
    <td>${escapeHtml(row.notes || "—")}</td>
  </tr>`).join("");
}
function renderWeeklyChart(records) {
  const now = new Date();
  const sunday = new Date(now);
  sunday.setHours(0, 0, 0, 0);
  sunday.setDate(sunday.getDate() - sunday.getDay());
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(sunday);
    date.setDate(sunday.getDate() + index);
    const key = localDateKey(date);
    const hours = records
      .filter((row) => row.clock_in.slice(0, 10) === key)
      .reduce((sum, row) => sum + netHours(row), 0);
    return { label: date.toLocaleDateString("he-IL", { weekday: "short" }), hours, key };
  });
  const maximum = Math.max(8, ...days.map((day) => day.hours));
  const total = days.reduce((sum, day) => sum + day.hours, 0);
  $("#weekly-total").textContent = `${durationText(total)} שעות`;
  $("#weekly-chart").innerHTML = days.map((day) => {
    const height = day.hours ? Math.max(5, (day.hours / maximum) * 100) : 0;
    const value = durationText(day.hours);
    return `<div class="weekly-day" aria-label="${day.label}: ${value}">
      <strong>${day.hours ? value : "—"}</strong>
      <div class="weekly-bar-track"><span class="weekly-bar" style="height:${height}%"></span></div>
      <span class="weekly-day-label">${day.label}</span>
    </div>`;
  }).join("");
}

function renderDashboard() {
  const records = state.attendance;
  const todayRows = records.filter((row) => row.clock_in.slice(0, 10) === today());
  const weekStart = new Date(); weekStart.setDate(weekStart.getDate() - weekStart.getDay()); weekStart.setHours(0, 0, 0, 0);
  const monthKey = monthValue();
  const sum = (rows) => rows.reduce((total, row) => total + netHours(row), 0);
  $("#today-hours").textContent = durationText(sum(todayRows));
  $("#week-hours").textContent = durationText(sum(records.filter((row) => new Date(row.clock_in) >= weekStart)));
  $("#month-hours").textContent = durationText(sum(records.filter((row) => row.clock_in.slice(0, 7) === monthKey)));
  renderWeeklyChart(records);
  const latest = records[0];
  $("#latest-entry").innerHTML = latest ? `<div class="latest-content">
    <div class="latest-item"><span>תאריך</span><strong>${formatDate(latest.clock_in.slice(0, 10))}</strong></div>
    <div class="latest-item"><span>שעות עבודה</span><strong>${durationText(netHours(latest))}</strong></div>
    <div class="latest-item"><span>כניסה</span><strong>${formatTime(latest.clock_in)}</strong></div>
    <div class="latest-item"><span>יציאה</span><strong>${formatTime(latest.clock_out)}</strong></div>
  </div>` : '<div class="empty-state">אין עדיין דיווחים להצגה.</div>';
  renderRows("#recent-rows", records.slice(0, 5));
  renderShiftControls();
}

async function loadProfile() {
  const { data, error } = await supabase.from("profiles").select("*").eq("id", state.user.id).maybeSingle();
  if (error) throw error;
  if (data?.is_active === false) {
    await supabase.auth.signOut();
    throw new Error("החשבון הושבת. פנה למנהל המערכת.");
  }
  state.profile = data;
  if (!data) {
    const suggestedName = state.user.user_metadata?.full_name || state.user.email?.split("@")[0] || "משתמש";
    const { data: created, error: insertError } = await supabase.from("profiles").insert({ id: state.user.id, full_name: suggestedName }).select().single();
    if (insertError) throw insertError;
    state.profile = created;
  }
  updateProfile();
}
async function loadAttendance() {
  const { data, error } = await supabase.from("attendance").select("*").eq("employee_id", state.user.id).order("clock_in", { ascending: false }).limit(500);
  if (error) throw error;
  state.attendance = data || [];
  state.activeShift = state.attendance.find((row) => !row.clock_out) || null;
  renderDashboard();
  if (state.currentView === "attendance") renderAttendance();
}
function renderAttendance() {
  const month = $("#attendance-month").value || monthValue();
  renderRows("#attendance-rows", state.attendance.filter((row) => row.clock_in.startsWith(month)));
}

async function loadManualAttendanceEmployees() {
  const panel = $("#manual-attendance-panel");
  const select = $("#manual-attendance-employee");
  if (state.profile?.role !== "manager") {
    panel.classList.add("hidden");
    return;
  }
  panel.classList.remove("hidden");
  if (!state.employees.length) await loadEmployees();
  const employees = state.employees.filter((employee) => employee.role !== "manager" && employee.is_active !== false);
  select.innerHTML = employees.map((employee) => `<option value="${employee.id}">${escapeHtml(employee.full_name || employee.id)}</option>`).join("");
  select.disabled = employees.length === 0;
  if (!employees.length) setMessage("#manual-attendance-message", "לא נמצאו עובדים לבחירה.");
}

async function saveManualAttendance(event) {
  event.preventDefault();
  if (state.profile?.role !== "manager") return setMessage("#manual-attendance-message", "רק מנהל יכול להוסיף דיווח ידני.");
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form).entries());
  const button = form.querySelector('button[type="submit"]');
  const label = button.textContent;
  const start = new Date(`${values.work_date}T${values.clock_in}`);
  const end = new Date(`${values.work_date}T${values.clock_out}`);
  const breakMinutes = Number(values.break_minutes);
  if (!values.employee_id) return setMessage("#manual-attendance-message", "בחר עובד.");
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
    return setMessage("#manual-attendance-message", "שעת היציאה חייבת להיות מאוחרת משעת הכניסה באותו יום.");
  }
  if (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes * 60000 >= end - start) {
    return setMessage("#manual-attendance-message", "משך ההפסקה חייב להיות מספר דקות קטן ממשך המשמרת.");
  }
  const breaks = breakMinutes ? [{
    start: new Date(start.getTime() + 60000).toISOString(),
    end: new Date(start.getTime() + 60000 + breakMinutes * 60000).toISOString()
  }] : [];
  setBusy(button, true, "שומר דיווח...");
  setMessage("#manual-attendance-message");
  try {
    const { error } = await supabase.from("attendance").insert({
      employee_id: values.employee_id,
      clock_in: start.toISOString(),
      clock_out: end.toISOString(),
      breaks,
      on_break: false,
      notes: values.notes.trim() ? `דיווח ידני: ${values.notes.trim()}` : "דיווח ידני"
    });
    if (error) throw error;
    form.reset();
    form.elements.break_minutes.value = "0";
    setMessage("#manual-attendance-message", "הדיווח הידני נשמר בהצלחה.");
    await loadAttendance();
    renderAttendance();
    notify("נוסף דיווח שעות ידני.");
  } catch (error) {
    setMessage("#manual-attendance-message", error.message || "לא ניתן לשמור את הדיווח.");
  } finally {
    setBusy(button, false, label);
  }
}
async function createEmployee(event) {
  event.preventDefault();
  if (state.profile?.role !== "manager") return notify("אין הרשאה להוסיף עובדים.");
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const originalLabel = button.textContent;
  const values = Object.fromEntries(new FormData(form).entries());
  setBusy(button, true, "יוצר עובד...");
  setMessage("#employee-form-message");
  try {
    const { data, error } = await supabase.functions.invoke("create-employee", { body: values });
    if (error) {
      let details = data?.error;
      if (!details && error.context instanceof Response) {
        try {
          const responseBody = await error.context.clone().json();
          details = responseBody?.error;
        } catch {
          details = "";
        }
      }
      throw new Error(details || error.message || "לא ניתן ליצור עובד.");
    }
    if (data?.error) throw new Error(data.error);
    form.reset();
    setMessage("#employee-form-message", data?.message || "העובד נוצר בהצלחה.");
    await loadEmployees();
    notify("העובד נוסף למערכת.");
  } catch (error) {
    setMessage("#employee-form-message", error.message || "לא ניתן ליצור עובד.");
  } finally {
    setBusy(button, false, originalLabel);
  }
}
async function loadLeaveData() {
  const isManager = state.profile?.role === "manager";
  const [{ data: requests, error: requestError }, { data: balance, error: balanceError }] = await Promise.all([
    supabase.from("leave_requests").select("*").order("created_at", { ascending: false }),
    supabase.from("employee_leave_balances").select("*").eq("employee_id", state.user.id).maybeSingle()
  ]);
  if (requestError) return notify(requestError.message);
  if (balanceError) return notify(balanceError.message);
  state.leaveRequests = requests || [];
  state.leaveBalance = balance || { vacation_days: 0, sick_days: 0 };
  const approvedVacation = state.leaveRequests.filter((request) => request.employee_id === state.user.id && request.leave_type === "vacation" && request.status === "approved").reduce((sum, request) => sum + Number(request.requested_days), 0);
  const approvedSick = state.leaveRequests.filter((request) => request.employee_id === state.user.id && request.leave_type === "sick" && request.status === "approved").reduce((sum, request) => sum + Number(request.requested_days), 0);
  $("#vacation-balance").textContent = Math.max(0, Number(state.leaveBalance.vacation_days) - approvedVacation).toLocaleString("he-IL");
  $("#sick-balance").textContent = Math.max(0, Number(state.leaveBalance.sick_days) - approvedSick).toLocaleString("he-IL");
  $("#leave-balance-editor").classList.toggle("hidden", !isManager);
  document.querySelectorAll("#view-leave .manager-only").forEach((item) => item.classList.toggle("hidden", !isManager));
  $("#leave-list-title").textContent = isManager ? "כל בקשות העובדים" : "הבקשות שלי";
  if (isManager) {
    if (!state.employees.length) await loadEmployees();
    $("#leave-employee-select").innerHTML = state.employees.filter((employee) => employee.role !== "manager" && employee.is_active !== false).map((employee) => `<option value="${employee.id}">${escapeHtml(employee.full_name)}</option>`).join("");
  }
  renderLeaveRequests();
}
function renderLeaveRequests() {
  const isManager = state.profile?.role === "manager";
  const rows = state.leaveRequests.map((request) => {
    const status = { pending: "ממתין לאישור", approved: "אושר", rejected: "נדחה" }[request.status] || request.status;
    const type = request.leave_type === "vacation" ? "חופשה" : "מחלה";
    const actions = isManager && request.status === "pending" ? `<button class="text-button leave-action" data-id="${request.id}" data-status="approved">אישור</button><button class="text-button leave-action" data-id="${request.id}" data-status="rejected">דחייה</button>` : "—";
    const employee = isManager ? state.employees.find((item) => item.id === request.employee_id)?.full_name || "עובד" : "";
    return `<tr><td>${type}${employee ? `<small class="leave-employee-name">${escapeHtml(employee)}</small>` : ""}</td><td>${formatDate(request.start_date)} – ${formatDate(request.end_date)}</td><td>${Number(request.requested_days)}</td><td><span class="leave-status ${request.status}">${status}</span></td><td>${escapeHtml(request.note || "—")}</td>${isManager ? `<td>${actions}</td>` : ""}</tr>`;
  }).join("");
  $("#leave-request-rows").innerHTML = rows || `<tr><td colspan="${isManager ? 6 : 5}" class="empty-state">אין בקשות להצגה.</td></tr>`;
}
async function submitLeaveRequest(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form).entries());
  if (values.end_date < values.start_date) return setMessage("#leave-form-message", "תאריך הסיום חייב להיות אחרי תאריך ההתחלה.");
  const button = form.querySelector('button[type="submit"]');
  const label = button.textContent;
  setBusy(button, true, "שולח בקשה...");
  setMessage("#leave-form-message");
  try {
    const { error } = await supabase.from("leave_requests").insert({
      employee_id: state.user.id,
      leave_type: values.leave_type,
      start_date: values.start_date,
      end_date: values.end_date,
      requested_days: Number(values.requested_days),
      note: values.note.trim() || null
    });
    if (error) throw error;
    form.reset();
    setMessage("#leave-form-message", "הבקשה נשלחה למנהל.");
    await loadLeaveData();
  } catch (error) {
    setMessage("#leave-form-message", error.message || "לא ניתן לשלוח בקשה.");
  } finally {
    setBusy(button, false, label);
  }
}
async function saveLeaveBalance(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form).entries());
  const button = form.querySelector('button[type="submit"]');
  const label = button.textContent;
  setBusy(button, true, "שומר...");
  setMessage("#leave-balance-message");
  try {
    const { error } = await supabase.from("employee_leave_balances").upsert({
      employee_id: values.employee_id,
      vacation_days: Number(values.vacation_days),
      sick_days: Number(values.sick_days),
      updated_at: new Date().toISOString()
    });
    if (error) throw error;
    setMessage("#leave-balance-message", "היתרות נשמרו.");
    if (values.employee_id === state.user.id) await loadLeaveData();
  } catch (error) {
    setMessage("#leave-balance-message", error.message || "לא ניתן לשמור יתרות.");
  } finally {
    setBusy(button, false, label);
  }
}
async function reviewLeaveRequest(event) {
  const button = event.target.closest(".leave-action");
  if (!button) return;
  const { error } = await supabase.from("leave_requests").update({
    status: button.dataset.status,
    reviewed_by: state.user.id,
    reviewed_at: new Date().toISOString()
  }).eq("id", button.dataset.id).eq("status", "pending");
  if (error) return notify(error.message);
  await loadLeaveData();
  notify(button.dataset.status === "approved" ? "הבקשה אושרה." : "הבקשה נדחתה.");
}

function renderEmployeeRows() {
  const query = $("#employee-search").value.trim().toLocaleLowerCase("he");
  const filtered = state.employees.filter((employee) =>
    [employee.full_name, employee.department, employee.email].some((value) => String(value || "").toLocaleLowerCase("he").includes(query))
  );
  $("#employee-rows").innerHTML = filtered.map((employee) => `<tr>
    <td><span class="employee-name-cell"><span class="employee-avatar">${escapeHtml((employee.full_name || "?").trim().charAt(0))}</span>${escapeHtml(employee.full_name || "—")}</span></td>
    <td>${escapeHtml(employee.department || "—")}</td>
    <td><span class="role-pill ${employee.role === "manager" ? "manager" : ""}">${employee.role === "manager" ? "מנהל" : "עובד"}</span></td>
    <td><span class="employee-status ${employee.is_active === false ? "inactive" : "active"}">${employee.is_active === false ? "מושבת" : "פעיל"}</span></td>
    <td>${formatDate(employee.created_at?.slice(0, 10))}</td>
    <td><div class="employee-actions"><button class="secondary-button small" type="button" data-employee-edit="${employee.id}" ${employee.role === "manager" ? "disabled" : ""}>עריכה</button><button class="text-button employee-toggle-button" type="button" data-employee-toggle="${employee.id}" data-active="${employee.is_active !== false}" ${employee.role === "manager" ? "disabled" : ""}>${employee.is_active === false ? "הפעלה" : "השבתה"}</button></div></td>
  </tr>`).join("") || '<tr><td colspan="6" class="empty-state">לא נמצאו עובדים מתאימים.</td></tr>';
}
async function loadEmployees() {
  if (state.profile?.role !== "manager") return;
  const { data, error } = await supabase.from("profiles").select("id, full_name, email, department, role, created_at, is_active").order("full_name");
  if (error) return notify(error.message);
  state.employees = data || [];
  renderEmployeeRows();
}
function openEmployeeEditor(employee) {
  const form = $("#employee-edit-form");
  form.elements.employee_id.value = employee.id;
  form.elements.full_name.value = employee.full_name || "";
  form.elements.email.value = employee.email || "";
  form.elements.department.value = employee.department || "";
  form.elements.password.value = "";
  setMessage("#employee-edit-message");
  $("#employee-edit-dialog").showModal();
}
async function saveEmployeeChanges(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form).entries());
  const button = form.querySelector('button[type="submit"]');
  const label = button.textContent;
  setBusy(button, true, "שומר...");
  setMessage("#employee-edit-message");
  try {
    const { data, error } = await supabase.functions.invoke("manage-employee", { body: { action: "update", ...values } });
    if (error) {
      let details = data?.error;
      if (!details && error.context instanceof Response) {
        try { details = (await error.context.clone().json())?.error; } catch { details = ""; }
      }
      throw new Error(details || error.message || "לא ניתן לעדכן עובד.");
    }
    if (data?.error) throw new Error(data.error);
    $("#employee-edit-dialog").close();
    await loadEmployees();
    notify("פרטי העובד עודכנו.");
  } catch (error) {
    setMessage("#employee-edit-message", error.message || "לא ניתן לעדכן עובד.");
  } finally {
    setBusy(button, false, label);
  }
}
let pendingEmployeeStatus = null;

function toggleEmployeeStatus(button) {
  const employee = state.employees.find((item) => item.id === button.dataset.employeeToggle);
  if (!employee || employee.role === "manager") return;
  const activate = employee.is_active === false;
  pendingEmployeeStatus = { button, employee, activate };
  $("#employee-status-title").textContent = activate ? "הפעלת עובד" : "השבתת עובד";
  $("#employee-status-description").textContent = activate
    ? "העובד יוכל להתחבר למערכת ולדווח שעות מחדש."
    : "העובד לא יוכל להתחבר למערכת. היסטוריית השעות והנתונים שלו יישמרו.";
  $("#employee-status-confirm").textContent = activate ? "הפעלת עובד" : "השבתת עובד";
  $("#employee-status-confirm").classList.toggle("danger-button", !activate);
  $("#employee-status-confirm").classList.toggle("primary-button", activate);
  $("#employee-status-dialog").showModal();
}

async function confirmEmployeeStatusChange() {
  if (!pendingEmployeeStatus) return;
  const { button, employee, activate } = pendingEmployeeStatus;
  pendingEmployeeStatus = null;
  $("#employee-status-dialog").close();
  const action = activate ? "activate" : "deactivate";
  const label = button.textContent;
  const confirmButton = $("#employee-status-confirm");
  setBusy(button, true, "מעדכן...");
  setBusy(confirmButton, true, "מעדכן...");
  try {
    const { data, error } = await supabase.functions.invoke("manage-employee", { body: { action, employee_id: employee.id } });
    if (error) {
      let details = data?.error;
      if (!details && error.context instanceof Response) {
        try { details = (await error.context.clone().json())?.error; } catch { details = ""; }
      }
      throw new Error(details || error.message || "לא ניתן לעדכן את העובד.");
    }
    if (data?.error) throw new Error(data.error);
    await loadEmployees();
    notify(activate ? "העובד הופעל מחדש." : "העובד הושבת. הנתונים נשמרו.");
  } catch (error) {
    notify(error.message || "לא ניתן לעדכן את העובד.");
  } finally {
    setBusy(button, false, label);
    setBusy(confirmButton, false, activate ? "הפעלת עובד" : "השבתת עובד");
  }
}

async function loadReports() {
  if (state.profile?.role !== "manager") return;
  const month = $("#report-month").value || monthValue();
  const start = new Date(`${month}-01T00:00:00`);
  const end = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1);
  const { data, error } = await supabase.from("attendance").select("employee_id, clock_in, clock_out, breaks, on_break").gte("clock_in", start.toISOString()).lt("clock_in", end.toISOString());
  if (error) return notify(error.message);
  const totals = new Map();
  (data || []).forEach((row) => {
    const current = totals.get(row.employee_id) || { hours: 0, days: new Set() };
    current.hours += netHours(row);
    current.days.add(row.clock_in.slice(0, 10));
    totals.set(row.employee_id, current);
  });
  let employees = state.employees;
  if (!employees.length) { const { data: employeeData, error: employeeError } = await supabase.from("profiles").select("id, full_name, department"); if (employeeError) return notify(employeeError.message); employees = employeeData || []; }
  const reportRows = employees.filter((employee) => totals.has(employee.id)).map((employee) => {
    const total = totals.get(employee.id);
    return { name: employee.full_name, department: employee.department, days: total.days.size, hours: total.hours };
  });
  state.reportRows = reportRows;
  $("#report-rows").innerHTML = reportRows.map((row) => `<tr><td>${escapeHtml(row.name || "—")}</td><td>${escapeHtml(row.department || "—")}</td><td>${row.days}</td><td><strong>${durationText(row.hours)}</strong></td></tr>`).join("") || '<tr><td colspan="4" class="empty-state">אין נתונים לחודש זה.</td></tr>';
}
function nextMonth(month) {
  const [year, number] = month.split("-").map(Number);
  return new Date(year, number, 1).toISOString();
}
async function runAction(action) {
  const buttons = { in: $("#clock-in-button"), out: $("#clock-out-button"), breakStart: $("#break-start-button"), breakEnd: $("#break-end-button") };
  const button = buttons[action];
  setBusy(button, true);
  setMessage("#attendance-message");
  try {
    const now = new Date().toISOString();
    if (action === "in") {
      const { error } = await supabase.from("attendance").insert({ employee_id: state.user.id, clock_in: now, breaks: [], on_break: false });
      if (error) throw error;
    } else {
      if (!state.activeShift) throw new Error("לא נמצאה משמרת פעילה.");
      const current = state.activeShift;
      let update;
      if (action === "out") {
        if (current.on_break) throw new Error("יש לסיים את ההפסקה לפני סיום יום העבודה.");
        update = { clock_out: now, on_break: false };
      } else if (action === "breakStart") {
        if (current.on_break) throw new Error("אתה כבר נמצא בהפסקה.");
        update = { on_break: true, breaks: [...(current.breaks || []), { start: now, end: null }] };
      } else {
        const breaks = [...(current.breaks || [])];
        const last = breaks[breaks.length - 1];
        if (!current.on_break || !last || last.end) throw new Error("לא נמצאה הפסקה פעילה.");
        breaks[breaks.length - 1] = { ...last, end: now };
        update = { on_break: false, breaks };
      }
      const { error } = await supabase.from("attendance").update(update).eq("id", current.id).eq("employee_id", state.user.id);
      if (error) throw error;
    }
    await loadAttendance();
    notify("הדיווח נשמר בהצלחה.");
  } catch (error) {
    setMessage("#attendance-message", error.message);
  } finally {
    setBusy(button, false);
  }
}
async function signIn(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button[type=submit]");
  const originalLabel = button.textContent;
  setBusy(button, true, "מתחבר...");
  setMessage("#auth-message");
  try { const form = new FormData(event.currentTarget); const { error } = await supabase.auth.signInWithPassword({ email: form.get("email"), password: form.get("password") }); if (error) throw error; }
  catch (error) { setMessage("#auth-message", error.message); }
  finally { setBusy(button, false, originalLabel); }
}
async function registerPasskey() {
  const button = $("#passkey-register-button");
  if (!window.isSecureContext || !("PublicKeyCredential" in window)) {
    setMessage("#passkey-message", "המכשיר או הדפדפן אינם תומכים באימות ביומטרי מאובטח.");
    return;
  }
  const originalLabel = button.textContent;
  setBusy(button, true, "מגדיר...");
  setMessage("#passkey-message");
  try {
    const { error } = await supabase.auth.registerPasskey();
    if (error) throw error;
    setMessage("#passkey-message", "האימות הביומטרי הוגדר בהצלחה במכשיר הזה.");
    notify("מפתח הגישה נשמר בהצלחה.");
  } catch (error) {
    setMessage("#passkey-message", error.message || "לא ניתן להגדיר אימות ביומטרי.");
  } finally {
    setBusy(button, false, originalLabel);
  }
}
let otpEmail = "";

function setOtpMode(enabled) {
  $("#password-login-fields").classList.toggle("hidden", enabled);
  $("#email-otp-toggle").classList.toggle("hidden", enabled);
  $("#passkey-sign-in-button").classList.toggle("hidden", enabled);
  $("#email-otp-form").classList.toggle("hidden", !enabled);
  $("#password").required = !enabled;
  $("#email").readOnly = enabled;
  if (enabled) $("#email-otp-code").focus();
}

async function requestEmailOtp() {
  const email = $("#email").value.trim().toLowerCase();
  if (!email) {
    setMessage("#auth-message", "יש להזין כתובת אימייל.");
    $("#email").focus();
    return;
  }
  const button = $("#email-otp-toggle");
  setBusy(button, true, "שולח קוד...");
  setMessage("#auth-message");
  try {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: false }
    });
    if (error) throw error;
    otpEmail = email;
    setOtpMode(true);
    setMessage("#auth-message", "שלחנו קוד בן 6 ספרות לכתובת המייל שלך.");
  } catch (error) {
    setMessage("#auth-message", error.message || "לא ניתן לשלוח קוד למייל.");
  } finally {
    setBusy(button, false, "כניסה עם קוד חד־פעמי למייל");
  }
}

async function verifyEmailOtp(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  const originalLabel = button.textContent;
  const token = $("#email-otp-code").value.trim();
  if (!/^\d{6}$/.test(token)) {
    setMessage("#auth-message", "יש להזין קוד בן 6 ספרות.");
    return;
  }
  setBusy(button, true, "מאמת קוד...");
  setMessage("#auth-message");
  try {
    const { error } = await supabase.auth.verifyOtp({
      email: otpEmail,
      token,
      type: "email"
    });
    if (error) throw error;
  } catch (error) {
    setMessage("#auth-message", error.message || "הקוד שגוי או שפג תוקפו.");
  } finally {
    setBusy(button, false, originalLabel);
  }
}

async function resendEmailOtp() {
  if (!otpEmail) return;
  const button = $("#email-otp-resend");
  setBusy(button, true, "שולח...");
  setMessage("#auth-message");
  try {
    const { error } = await supabase.auth.signInWithOtp({
      email: otpEmail,
      options: { shouldCreateUser: false }
    });
    if (error) throw error;
    setMessage("#auth-message", "שלחנו קוד חדש. בדוק את תיבת הדואר.");
  } catch (error) {
    setMessage("#auth-message", error.message || "לא ניתן לשלוח קוד נוסף.");
  } finally {
    setBusy(button, false, "שליחת קוד נוסף");
  }
}

async function signInWithPasskey() {
  const button = $("#passkey-sign-in-button");
  if (!window.isSecureContext || !("PublicKeyCredential" in window)) {
    setMessage("#auth-message", "הדפדפן או המכשיר אינם תומכים ב-Passkeys.");
    return;
  }
  const originalLabel = button.textContent;
  setBusy(button, true, "ממתין לאימות...");
  setMessage("#auth-message");
  try {
    const { error } = await supabase.auth.signInWithPasskey();
    if (error) throw error;
  } catch (error) {
    setMessage("#auth-message", error.message || "הכניסה הביומטרית נכשלה.");
  } finally {
    setBusy(button, false, originalLabel);
  }
}
function renderMyProfile() {
  const form = $("#my-profile-form");
  if (!form || !state.profile) return;
  form.elements.full_name.value = state.profile.full_name || "";
  form.elements.department.value = state.profile.department || "";
  $("#profile-email").value = state.user?.email || "";
  $("#profile-role").value = state.profile.role === "manager" ? "מנהל" : "עובד";
}

async function saveMyProfile(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form).entries());
  const button = form.querySelector('button[type="submit"]');
  const label = button.textContent;
  const fullName = values.full_name.trim();
  if (fullName.length < 2) return setMessage("#my-profile-message", "יש להזין שם מלא.");
  setBusy(button, true, "שומר...");
  setMessage("#my-profile-message");
  try {
    const { data, error } = await supabase.from("profiles")
      .update({ full_name: fullName, department: values.department.trim() || null })
      .eq("id", state.user.id)
      .select()
      .single();
    if (error) throw error;
    state.profile = { ...state.profile, ...data };
    updateProfile();
    setMessage("#my-profile-message", "הפרטים עודכנו בהצלחה.");
  } catch (error) {
    setMessage("#my-profile-message", error.message || "לא ניתן לעדכן את הפרטים.");
  } finally {
    setBusy(button, false, label);
  }
}

async function changeMyPassword(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form).entries());
  if (values.password.length < 8) return setMessage("#my-password-message", "הסיסמה חייבת להכיל לפחות 8 תווים.");
  if (values.password !== values.password_confirm) return setMessage("#my-password-message", "הסיסמאות אינן תואמות.");
  const button = form.querySelector('button[type="submit"]');
  const label = button.textContent;
  setBusy(button, true, "מעדכן...");
  setMessage("#my-password-message");
  try {
    const { error } = await supabase.auth.updateUser({ password: values.password });
    if (error) throw error;
    form.reset();
    setMessage("#my-password-message", "הסיסמה עודכנה בהצלחה.");
  } catch (error) {
    setMessage("#my-password-message", error.message || "לא ניתן לעדכן סיסמה.");
  } finally {
    setBusy(button, false, label);
  }
}

async function initializeSession(session) {
  if (!session?.user) {
    state.user = null; state.profile = null;
    showAuth();
    setConnection(false, "לא מחובר");
    return;
  }
  state.user = session.user;
  try {
    await loadProfile();
    showApp();
    setConnection(true, "מחובר למסד הנתונים");
    await loadAttendance();
  } catch (error) {
    showAuth(`שגיאה בטעינת המשתמש: ${error.message}`);
    setConnection(false, "שגיאת חיבור");
  }
}
async function exportMyAttendance() {
  const button = $("#export-my-attendance-button");
  const originalLabel = button.textContent;
  setBusy(button, true, "מכין קובץ...");
  try {
    const XLSX = window.XLSX;
    if (!XLSX) throw new Error("רכיב יצירת קובצי Excel לא נטען. רענן את העמוד ונסה שוב.");

    const month = $("#attendance-month").value || monthValue();
    const monthStart = `${month}-01`;
    const [year, monthNumber] = month.split("-").map(Number);
    const monthEnd = localDateKey(new Date(year, monthNumber, 0));

    const [{ data: requests, error: requestError }, { data: balance, error: balanceError }] = await Promise.all([
      supabase.from("leave_requests")
        .select("leave_type, start_date, end_date, requested_days, status, note")
        .eq("employee_id", state.user.id)
        .order("start_date", { ascending: false }),
      supabase.from("employee_leave_balances")
        .select("vacation_days, sick_days")
        .eq("employee_id", state.user.id)
        .maybeSingle()
    ]);
    if (requestError) throw requestError;
    if (balanceError) throw balanceError;

    const attendanceRecords = state.attendance.filter((row) => row.clock_in?.startsWith(month));
    const leaveRequests = requests || [];
    const approved = leaveRequests.filter((request) => request.status === "approved");
    const approvedVacation = approved
      .filter((request) => request.leave_type === "vacation")
      .reduce((sum, request) => sum + Number(request.requested_days || 0), 0);
    const approvedSick = approved
      .filter((request) => request.leave_type === "sick")
      .reduce((sum, request) => sum + Number(request.requested_days || 0), 0);
    const vacationEntitlement = Number(balance?.vacation_days || 0);
    const sickEntitlement = Number(balance?.sick_days || 0);

    if (!attendanceRecords.length && !leaveRequests.length && !balance) {
      notify("אין דיווחי שעות או נתוני חופשה ומחלה לייצוא.");
      return;
    }

    const statusLabels = { pending: "ממתין לאישור", approved: "אושר", rejected: "נדחה" };
    const createLeaveRows = (type) => {
      const rows = leaveRequests
        .filter((request) => request.leave_type === type &&
          request.start_date <= monthEnd && request.end_date >= monthStart)
        .map((request) => [
          request.start_date || "",
          request.end_date || "",
          Number(request.requested_days || 0),
          statusLabels[request.status] || request.status || "",
          request.note || ""
        ]);
      return [
        ["מתאריך", "עד תאריך", "מספר ימים", "סטטוס", "הערה"],
        ...(rows.length ? rows : [["אין בקשות בתקופה שנבחרה", "", "", "", ""]])
      ];
    };

    const workbook = XLSX.utils.book_new();
    const addSheet = (name, rows, widths) => {
      const sheet = XLSX.utils.aoa_to_sheet(rows);
      sheet["!cols"] = widths.map((wch) => ({ wch }));
      XLSX.utils.book_append_sheet(workbook, sheet, name);
    };

    const attendanceRows = [
      ["תאריך", "שעת כניסה", "שעת יציאה", "משך הפסקות", "סה״כ שעות", "הערות"],
      ...attendanceRecords.map((row) => [
        formatDate(row.clock_in.slice(0, 10)),
        formatTime(row.clock_in),
        formatTime(row.clock_out),
        durationText(breakDuration(row.breaks)),
        durationText(netHours(row)),
        row.notes || ""
      ])
    ];
    addSheet("דיווחי שעות", attendanceRows, [18, 14, 14, 16, 16, 36]);

    addSheet("יתרות חופשה ומחלה", [
      ["סוג", "מכסה", "ימים שאושרו", "יתרה זמינה"],
      ["חופשה", vacationEntitlement, approvedVacation, Math.max(0, vacationEntitlement - approvedVacation)],
      ["מחלה", sickEntitlement, approvedSick, Math.max(0, sickEntitlement - approvedSick)]
    ], [20, 16, 18, 18]);

    addSheet("ימי חופשה", createLeaveRows("vacation"), [16, 16, 14, 20, 36]);
    addSheet("ימי מחלה", createLeaveRows("sick"), [16, 16, 14, 20, 36]);

    XLSX.writeFile(workbook, `דוח-אישי-${month}.xlsx`, { compression: true });
    notify("קובץ Excel אישי עם שעות, חופשות ומחלות הורד בהצלחה.");
  } catch (error) {
    console.error("Personal attendance and leave export failed:", error);
    notify(error.message || "לא ניתן לייצא את הדוח האישי.");
  } finally {
    setBusy(button, false, originalLabel);
  }
}

async function exportCsv() {
  if (state.profile?.role !== "manager") {
    notify("ייצוא דוחות זמין למנהלים בלבד.");
    return;
  }

  const button = $("#export-csv-button");
  const originalLabel = button.textContent;
  setBusy(button, true, "מכין קובץ...");
  try {
    const XLSX = window.XLSX;
    if (!XLSX) throw new Error("רכיב יצירת קובצי Excel לא נטען. רענן את העמוד ונסה שוב.");

    const month = $("#report-month").value || monthValue();
    const monthStart = `${month}-01`;
    const [year, monthNumber] = month.split("-").map(Number);
    const monthEnd = localDateKey(new Date(year, monthNumber, 0));

    const [
      { data: employees, error: employeeError },
      { data: balances, error: balanceError },
      { data: requests, error: requestError }
    ] = await Promise.all([
      supabase.from("profiles").select("id, full_name, department, role").neq("role", "manager").order("full_name"),
      supabase.from("employee_leave_balances").select("employee_id, vacation_days, sick_days"),
      supabase.from("leave_requests").select("employee_id, leave_type, start_date, end_date, requested_days, status, note").order("start_date")
    ]);

    if (employeeError) throw employeeError;
    if (balanceError) throw balanceError;
    if (requestError) throw requestError;

    const employeeRows = employees || [];
    const balanceRows = balances || [];
    const requestRows = requests || [];
    if (!employeeRows.length && !(state.reportRows || []).length) {
      notify("אין נתונים לייצוא.");
      return;
    }

    const employeeById = new Map(employeeRows.map((employee) => [employee.id, employee]));
    const balanceById = new Map(balanceRows.map((balance) => [balance.employee_id, balance]));
    const approvedById = new Map();

    requestRows.filter((request) => request.status === "approved").forEach((request) => {
      const totals = approvedById.get(request.employee_id) || { vacation: 0, sick: 0 };
      if (request.leave_type === "vacation") totals.vacation += Number(request.requested_days || 0);
      if (request.leave_type === "sick") totals.sick += Number(request.requested_days || 0);
      approvedById.set(request.employee_id, totals);
    });

    const hoursRows = [
      ["עובד", "מחלקה", "ימי עבודה", "שעות"],
      ...(state.reportRows || []).map((row) => [
        row.name || "",
        row.department || "",
        Number(row.days || 0),
        Number(Number(row.hours || 0).toFixed(2))
      ])
    ];
    const totalDays = (state.reportRows || []).reduce((sum, row) => sum + Number(row.days || 0), 0);
    const totalHours = (state.reportRows || []).reduce((sum, row) => sum + Number(row.hours || 0), 0);
    hoursRows.push(["סה״כ", "", totalDays, Number(totalHours.toFixed(2))]);

    const leaveBalanceRows = [
      ["עובד", "מחלקה", "מכסת חופשה", "חופשה שאושרה", "יתרת חופשה", "מכסת מחלה", "מחלה שאושרה", "יתרת מחלה"],
      ...employeeRows.map((employee) => {
        const balance = balanceById.get(employee.id) || {};
        const approved = approvedById.get(employee.id) || { vacation: 0, sick: 0 };
        const vacationTotal = Number(balance.vacation_days || 0);
        const sickTotal = Number(balance.sick_days || 0);
        return [
          employee.full_name || "",
          employee.department || "",
          vacationTotal,
          approved.vacation,
          Math.max(0, vacationTotal - approved.vacation),
          sickTotal,
          approved.sick,
          Math.max(0, sickTotal - approved.sick)
        ];
      })
    ];

    const statusLabels = { pending: "ממתין לאישור", approved: "אושר", rejected: "נדחה" };
    const typeLabels = { vacation: "חופשה", sick: "מחלה" };
    const monthlyRequests = requestRows.filter((request) =>
      request.start_date <= monthEnd && request.end_date >= monthStart
    );
    const leaveRequestRows = [
      ["עובד", "מחלקה", "סוג היעדרות", "מתאריך", "עד תאריך", "מספר ימים", "סטטוס", "הערה"],
      ...monthlyRequests.map((request) => {
        const employee = employeeById.get(request.employee_id);
        return [
          employee?.full_name || "עובד לא נמצא",
          employee?.department || "",
          typeLabels[request.leave_type] || request.leave_type || "",
          request.start_date || "",
          request.end_date || "",
          Number(request.requested_days || 0),
          statusLabels[request.status] || request.status || "",
          request.note || ""
        ];
      })
    ];

    const workbook = XLSX.utils.book_new();
    const addSheet = (name, data, widths) => {
      const sheet = XLSX.utils.aoa_to_sheet(data);
      sheet["!cols"] = widths.map((wch) => ({ wch }));
      XLSX.utils.book_append_sheet(workbook, sheet, name);
    };
    addSheet("דוח שעות", hoursRows, [24, 20, 14, 14]);
    addSheet("יתרות חופשה ומחלה", leaveBalanceRows, [24, 20, 14, 16, 14, 14, 14, 14]);
    addSheet("בקשות היעדרות", leaveRequestRows, [24, 20, 16, 14, 14, 12, 18, 36]);

    XLSX.writeFile(workbook, `דוח-נוכחות-חופשות-${month}.xlsx`, { compression: true });
    notify("קובץ Excel הכולל שעות, חופשות ומחלות נוצר.");
  } catch (error) {
    console.error("Excel export failed:", error);
    notify(error.message || "לא ניתן ליצור את קובץ האקסל.");
  } finally {
    setBusy(button, false, originalLabel);
  }
}
$("#sign-in-form").addEventListener("submit", signIn);
$("#email-otp-toggle").addEventListener("click", requestEmailOtp);
$("#email-otp-form").addEventListener("submit", verifyEmailOtp);
$("#email-otp-code").addEventListener("input", (event) => {
  event.currentTarget.value = event.currentTarget.value.replace(/\D/g, "").slice(0, 6);
});
$("#email-otp-resend").addEventListener("click", resendEmailOtp);
$("#email-otp-back").addEventListener("click", () => {
  setOtpMode(false);
  $("#email-otp-code").value = "";
  setMessage("#auth-message");
});
$("#passkey-sign-in-button").addEventListener("click", signInWithPasskey);
$("#passkey-register-button").addEventListener("click", registerPasskey);
$("#create-employee-form").addEventListener("submit", createEmployee);
$("#my-profile-form").addEventListener("submit", saveMyProfile);
$("#my-password-form").addEventListener("submit", changeMyPassword);
$("#employee-edit-form").addEventListener("submit", saveEmployeeChanges);
$("#employee-edit-cancel").addEventListener("click", () => $("#employee-edit-dialog").close());
$("#employee-status-cancel").addEventListener("click", () => {
  pendingEmployeeStatus = null;
  $("#employee-status-dialog").close();
});
$("#employee-status-confirm").addEventListener("click", confirmEmployeeStatusChange);
$("#employee-status-dialog").addEventListener("close", () => { pendingEmployeeStatus = null; });
$("#employee-rows").addEventListener("click", (event) => {
  const editButton = event.target.closest("[data-employee-edit]");
  const toggleButton = event.target.closest("[data-employee-toggle]");
  if (editButton) {
    const employee = state.employees.find((item) => item.id === editButton.dataset.employeeEdit);
    if (employee) openEmployeeEditor(employee);
  }
  if (toggleButton) void toggleEmployeeStatus(toggleButton);
});
$("#manual-attendance-form").addEventListener("submit", saveManualAttendance);
$("#leave-request-form").addEventListener("submit", submitLeaveRequest);
$("#leave-balance-form").addEventListener("submit", saveLeaveBalance);
$("#leave-request-rows").addEventListener("click", reviewLeaveRequest);
$("#sign-out-button").addEventListener("click", async () => { const { error } = await supabase.auth.signOut(); if (error) notify(`שגיאה ביציאה: ${error.message}`); });
$("#clock-in-button").addEventListener("click", () => runAction("in"));
$("#clock-out-button").addEventListener("click", () => runAction("out"));
$("#break-start-button").addEventListener("click", () => runAction("breakStart"));
$("#break-end-button").addEventListener("click", () => runAction("breakEnd"));
$("#refresh-button").addEventListener("click", async () => { if (!state.user) return; try { await loadAttendance(); notify("הנתונים עודכנו."); } catch (error) { notify(`שגיאה ברענון: ${error.message}`); } });
$("#attendance-month").value = monthValue();
$("#report-month").value = monthValue();
$("#attendance-month").addEventListener("change", renderAttendance);
$("#employee-search").addEventListener("input", renderEmployeeRows);
$("#report-month").addEventListener("change", loadReports);
$("#export-csv-button").addEventListener("click", exportCsv);
$("#export-my-attendance-button").addEventListener("click", exportMyAttendance);
$$(".nav-link").forEach((button) => button.addEventListener("click", () => switchView(button.dataset.view)));
$$("[data-go]").forEach((button) => button.addEventListener("click", () => switchView(button.dataset.go)));
renderClock();
window.setInterval(renderClock, 1000);
const { data: { session } } = await supabase.auth.getSession();
await initializeSession(session);
supabase.auth.onAuthStateChange((_event, sessionUpdate) => { void initializeSession(sessionUpdate); });

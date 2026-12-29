# My Supabase Hours Report

מערכת דיווח שעות עבודה המבוססת על HTML, CSS, JavaScript (Vanilla) ו-Supabase.

## מבנה הפרויקט

- `index.html` — מבנה המסכים
- `css/style.css` — קובץ העיצוב היחיד
- `js/supabase.js` — יצירת חיבור Supabase
- `js/app.js` — התחברות, נוכחות, סיכומים ודוחות

## הפעלה

אפשר להריץ דרך שרת סטטי מקומי (לא לפתוח את הקובץ ישירות):

```bash
python -m http.server 8080
```

ואז לפתוח `http://localhost:8080`.

## הגדרת Supabase

הפרויקט מחובר ל-Supabase project `HOURS-REPORT`.

הקוד משתמש בכתובת הפרויקט וב-Publishable Key בלבד. מפתח Publishable מיועד לשימוש בדפדפן; לעולם אין להכניס לכאן Service Role או Secret Key.

ודא שהמיגרציה של מסד הנתונים כבר הוחלה וש-RLS פעיל בטבלאות `profiles`, `attendance` ו-`application_settings`.

## יצירת משתמש ראשון

1. צור משתמש דרך Supabase Authentication.
2. התחבר לאפליקציה. אם אין רשומת פרופיל, האפליקציה תיצור פרופיל עובד אוטומטית.
3. כדי להעניק הרשאת מנהל, יש לעדכן את `app_metadata.role` של המשתמש ל-`manager` דרך סביבה מהימנה של Admin. אין לבצע זאת דרך הדפדפן או `user_metadata`.

## יכולות קיימות

- התחברות ויציאה באמצעות Supabase Auth.
- שעון כניסה ויציאה.
- התחלה וסיום הפסקה.
- סיכום שעות יומי, שבועי וחודשי.
- היסטוריית דיווחים וסינון לפי חודש.
- תצוגת עובדים ודוח חודשי למנהלים.
- ייצוא דוח CSV.
- ממשק רספונסיבי בעברית.

## בדיקות

הקוד נכתב כשלד ראשוני. יש לבצע בדיקות end-to-end מול משתמשי Auth אמיתיים (עובד ומנהל), במיוחד תרחישי RLS, פתיחת וסגירת משמרת והפסקות, לפני שימוש תפעולי.


## חיבור אינטרקום Hikvision לדיווח שעות

החיבור משתמש בשירות מקומי במחשב שנמצא באותה רשת של האינטרקום. אין לפתוח את האינטרקום לאינטרנט.

### רכיבים שהוגדרו
- Edge Function בשם `hikvision-attendance` שמקבלת אירועים, מאמתת טוקן ומעדכנת את טבלת `attendance`.
- טבלת `access_device_employee_map` למיפוי מספר העובד שבאינטרקום למשתמש באפליקציה.
- טבלת `access_device_events` למניעת קליטה כפולה ולתיעוד אירועים.
- סקריפט מקומי `hikvision-agent.py` שמאזין ל-ISAPI ושולח אירועים ל-Supabase.

### התקנה במחשב Windows
1. התקן Python 3 אם אינו מותקן.
2. פתח PowerShell בתיקיית הפרויקט והריץ:
   ```powershell
   py -m pip install -r requirements-hikvision.txt
   Copy-Item hikvision-agent.env.example hikvision-agent.env
   notepad hikvision-agent.env
   ```
3. צור טוקן אקראי:
   ```powershell
   $token = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
   $token
   ```
4. ב-Supabase Dashboard פתח Project Settings / Edge Functions / Secrets והוסף:
   - Key: `HIKVISION_AGENT_TOKEN`
   - Value: הטוקן שיצרת.
5. הדבק את אותו טוקן בשדה `HIKVISION_AGENT_TOKEN` בקובץ המקומי `hikvision-agent.env`. מלא גם את סיסמת האינטרקום. אין להעלות את הקובץ ל-Git.
6. הרץ:
   ```powershell
   py .\hikvision-agent.py
   ```

### מיפוי עובדים
בפעם הראשונה שהסוכן יקבל אירוע לא ממופה, הוא ידפיס את `employee_no`. כדי לשייך אותו לעובד, פתח Supabase SQL Editor, מצא את מזהה העובד:
```sql
select id, full_name from public.profiles where role = 'employee' and is_active = true;
``
ואז הוסף מיפוי (החלף את הערכים):
```sql
insert into public.access_device_employee_map (employee_no, employee_id)
values ('מספר_העובד_מהאינטרקום', 'UUID_של_העובד');
``

### כללי דיווח
- `checkIn` פותח משמרת.
- `checkOut` סוגר משמרת פתוחה.
- `breakOut` ו-`breakIn` מנהלים הפסקה.
- אירוע כפול מזוהה לפי מספר האירוע/חתימת התוכן ולא נרשם שוב.
- אירוע ללא מיפוי או ללא `attendanceStatus` מתאים אינו משנה שעות.

הסוכן חייב לפעול במחשב שנשאר דולק ומחובר לרשת המקומית. כדי לקבל דיווח אוטומטי לאורך היום, יש להשאירו פעיל או להגדיר הפעלה אוטומטית ב-Windows Task Scheduler. לפני הפעלה תפעולית יש לבצע אירוע כניסה ויציאה אמיתיים ולוודא שהם מופיעים בדוח השעות.


### הפעלה אוטומטית ב-Windows
אחרי שהגדרת את הקובץ `hikvision-agent.env` ובדקת שהסוכן מתחבר, הרץ פעם אחת ב-PowerShell מתוך תיקיית הפרויקט:
```powershell
powershell -ExecutionPolicy Bypass -File .\\install-hikvision-agent.ps1
```
הסקריפט ייצור משימה מתוזמנת ויפעיל את הסוכן בכל כניסה לחשבון Windows. המחשב חייב להיות דולק ומחובר לרשת המקומית.

# D16: สิ่งที่ SDK จริงทำกับ refresh และต้นแบบ Game Session แยก

**สรุป: ไม่เปลี่ยน Auth ของเกมจริงตอนนี้.** การแยก Game Session ตัดการเรียก Supabase ระหว่างเล่นได้ในต้นแบบ แต่เมื่อคิดค่าออกสิทธิ์ใหม่ตามอายุเซสชัน และการส่งข้อมูลเพิกถอน ยังไม่ยืนยัน 5 GB หรือ ฿1,000 ที่ 10K ตลอดเดือน. ไม่ปรับอายุ Supabase token, ไม่เปลี่ยน OAuth flow, ไม่ย้าย provider.

## SDK ที่เกมใช้อยู่

ไฟล์ประกอบ UI ของเกม [prepare_railway_secure.py ที่ pin](https://github.com/jtkmanga/Lucky-Game-GDevelop/blob/38681f5b115476da2588f1410081ce66771b39f8/tools/prepare_railway_secure.py) โหลด Supabase JS **2.48.1**, เรียก `createClient` โดยไม่เปลี่ยน Auth options และอ่าน `getSession` ก่อนเชื่อมเกม. ค่าเริ่มต้นของ [SDK รุ่นนี้](https://github.com/supabase/supabase-js/blob/v2.48.1/src/lib/constants.ts#L26-L31) เปิด auto-refresh/persist และระบุ implicit; การทดลองนี้จึง **ไม่ได้อ้างว่าเกมใช้ PKCE** หรือวัด Google redirect. SDK เป็นไฟล์ UMD ตัวเดียวกับที่อ้างในเกมที่ตรวจ SHA-256 แล้ว; Auth backend เป็น fixture 127.0.0.1, ไม่มี Supabase จริง. เล่นเวลาไปข้างหน้าใน Chromium ด้วย virtual clock; สองแท็บอยู่ browser context เดียว, ทั้งคู่ visible และมี Web Locks.

- `getSession()` 12 ครั้งเมื่อ token ยังใช้ได้: **0 refresh / 0 `/user`**. ไม่ควรนับทุกการเรียก SDK เป็น network refresh.
- ขยับเวลา 59 นาที แล้วอีก 60 นาทีโดย **ไม่เรียก `getSession`** ณ ช่วงหมุน: ได้ **1 refresh ต่อรอบรวมสองแท็บ** จาก timer. แท็บเดียวหรือหลายแท็บที่แชร์ session จึงไม่ใช่สอง refresh ต่อรอบในกรณีทดสอบนี้.
- ทดสอบหยุด timer ทั้งสองแท็บ: ผ่านอีกหนึ่งรอบเวลาไม่มี refresh เพิ่ม แต่เมื่อแอปอ่าน session ที่ใกล้/เลยหมดอายุพร้อมกัน กลับมี **1 refresh เพิ่ม**. จึงห้ามถือว่าปิด timer อย่างเดียวแก้ค่าใช้จ่ายหรือเป็นแพตช์ปลอดภัยสำหรับเกมจริง.
- `/user` ทั้งหมด 0 ใน browser fixture นี้ ไม่หักล้างการเรียก `/user` ฝั่ง Railway ตอน join ในโค้ดปัจจุบัน. ไม่ได้ทดสอบ browser ที่ไม่มี Web Locks, คนละ browser context/เครื่อง, background บนมือถือ, Google login จริงหรือ billed bytes. [ผล Chromium](sdk-results.json).

## ต้นแบบแยกสิทธิ์สำหรับเกม

PostgreSQL 17 local เก็บเพียง hash ของ credential เกมสุ่ม; issuer รับ UID + upstream session ID จากตัวตรวจที่เชื่อถือได้ (จุดเชื่อม Google/Supabase ยังเป็น callback จำลอง). ใช้ credential เดียวกับ replica ใหม่โดยต้องอ่าน DB และยืนยันว่าไม่ได้ revoke; หลัง bind ใช้ state ที่รู้สิทธิ์และวันหมดอายุ. ไม่อนุญาต Admin และ VIP ยังต้องตรวจสิทธิ์สด; การจ่ายคะแนน/Batch ACK เดิมไม่ถูกแก้.

- **1,000 การอนุญาตเล่น** หลัง bind ใช้ **0 B** เพิ่มจาก DB ในเส้นทางตรวจ session; ไม่ได้หมายความว่าการเล่นทั้งหมดหรือการจ่ายคะแนนไม่มี DB bytes. ค่า PG ตาม phase: ออก 37 B, bind 214 B, poll ว่าง 176 B, poll มี revoke หนึ่งรายการ 262 B (ขาลง หลัง handshake).
- สอง replica objects ใช้ PG connections แยก; reconnect ผ่านอีก connection ได้, หลังเขียน revoke การ bind ใหม่ถูกปฏิเสธทันที และ active socket ถูกปฏิเสธเมื่อ poll เห็นรายการ. ใช้ freshness 15 วินาที, feed ขาด/ล้าหรือหมดอายุให้ปฏิเสธ. Restart เริ่มที่หัว feed และการ bind ใหม่ตรวจ tombstone. ตรวจ loss ของรายการด้วย head/cursor ไม่ตรง.
- แบบนี้ยัง **ไม่ผ่าน** การเดิน revoke จาก Google/Supabase จริง, proxy HTTPS/cookie, CSRF, หลายโปรเซส Railway พร้อมกัน, failover/restore ของ DB, rate limits หรือ rollout. 5 วินาทีเป็นช่วง polling ในโมเดล ไม่ใช่ความหน่วงจริงที่รับรอง. Lab ไม่ได้ออกแบบ retention ของ durable journal หรือ cleanup ของ tombstones สำหรับ production; cache ใช้เฉพาะช่วงที่ credentials ยังอาจมีอายุ. อายุ 8 ชม. เป็นตัวเลขเทียบที่กำหนดใน fixture ไม่ใช่ข้อเสนอให้ยืด session หรือให้สิทธิ์ต่อโดยไม่ตรวจ upstream. [ผล PG](lease-results.json).

## แบบจำลองโควตา ไม่ใช่ยอดจริง

คง **3.068 GB** ของส่วนอื่นจาก [โมเดล Auth ก่อนหน้า](../auth-session-qa/AUTH_SESSION_EGRESS_TH.md) เพื่อไม่ตัดค่าใช้จ่ายซ้ำก่อนยืนยัน. ที่ 10K/31 วัน หากสมมติ credential อายุสูงสุด 8 ชั่วโมงและตรวจต้นทางตอนออกใหม่ทุกครั้ง จะต้องออกอย่างน้อย **930,000 ครั้ง** (ก่อนนับการหลุด/เลิกเล่น). ใช้ response สุดท้าย 1,843 B จาก HTTP fixture เดิมเป็นค่าฉากทัศน์ ไม่ใช่ขนาด Google/Supabase จริง. เพิ่ม PG issue/bind หนึ่งครั้งต่อสิทธิ์ และ poll shared log ทุก 5 วินาที. รวม **5.02 GB (1 replica), 5.11 GB (2), 5.30 GB (4)** ก่อน reconnect เพิ่ม, revoke จริง, TLS และกิจกรรมอื่นในองค์กร. ค่าจริงอาจต่ำหรือสูงกว่า; ผลไม่สนับสนุนการเปิดใช้ split session นี้เพื่ออ้างว่าผ่าน 5 GB. [คำนวณ](project.py) · [ตาราง](projection.json) · [Supabase egress](https://supabase.com/docs/guides/platform/manage-your-usage/egress).

**ทางที่เลือก:** คง Supabase เป็นบัญชีหลักและทางเดิน OAuth เดิมก่อน. รักษาจุดต่อ rematch ไม่ตรวจ Auth ซ้ำใน candidate ที่ยังปิดไว้, ไม่ต้องสร้างระบบ session อิสระมาแทนในตอนนี้. งานถัดไปที่จะทำพร้อมกันได้โดยไม่ใช้โควตาคือ ลด DB read/feed และ rank/VIP/recovery overhead ต่อ (ไม่ cache สิทธิ์), กับทดสอบ official SDK เมื่อกลับจาก background และ reconnect หลาย context. ก่อนเปิด split ต้องพิสูจน์ revocation จากต้นทาง, scope/expiry และความพร้อมเกมเมื่อ feed ไม่สด; จึงค่อยประเมินความถี่และ bytes ของ re-auth จริง. ไม่มีขั้นตอนที่ต้องให้เจ้าของบัญชีทำตอนนี้.

รัน Chromium: ดาวน์โหลดไฟล์ public `https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.48.1/dist/umd/supabase.min.js`, ตั้ง `LUCKY_SDK_UMD`, `LUCKY_PLAYWRIGHT` และ `LUCKY_CHROMIUM`, แล้วรัน `node sdk-probe.mjs`; hash mismatch จะหยุด. รัน PG: ตั้ง `PGBIN` พร้อม Node 24/pg ของ runtime แล้ว `bash run-lease.sh`; ล้าง PG ชั่วคราวหลังจบ. `python3 project.py` สร้างตารางซ้ำ. ไม่เก็บ JavaScript ของ vendor หรือ credential ใน repo.

$0 เพิ่ม ไม่ใช้ Supabase/Railway จริง ไม่แตะ UI v12/Production/เงินจริง. P0–P6 โค้ด/ทดสอบ/พร้อมจริง P0 100/100/N/A, P1 90/95/80, P2 90/98/65, P3 88/98/46, P4 76/95/77, P5 99/99/30, P6 0/0/0; รวมคงเดิม 79.20/87.35/55.37%.

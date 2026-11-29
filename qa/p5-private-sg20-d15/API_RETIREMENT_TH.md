# P5: ตัวควบคุมสำหรับหยุด Railway ตาม Deployment ID

**ผ่าน 50/50 ในเครื่อง** รวม regression จาก dashboard smoke ที่ผ่านแล้ว ส่วน API รอบนี้ใช้ response จำลองเท่านั้น ไม่ส่ง mutation จริง.

- ตรึง Railway GraphQL endpoint, ใช้เฉพาะ Project-Access-Token ของ environment ที่กำหนด และไม่ตาม redirect. ไม่ค้นหา secret หรือ fallback ไป account/workspace token. ไม่ส่ง provider error ที่อาจสะท้อน secret ลง log. [Railway Public API](https://docs.railway.com/integrations/api)
- อ่าน deployment list ตาม project/environment/service ก่อน mutation ที่ระบุ ID. ปฏิเสธรายการผิด/ซ้ำ/ไม่ครบ, partial GraphQL หรือสถานะเปลี่ยน. Cancel เฉพาะ queued/building; remove เฉพาะ success/sleeping. ไม่ใช้ delete/redeploy/latest. หาก ACK หาย ไม่ยิงคำสั่งเดิมซ้ำ และต้องยืนยันผลจาก readback แยก. [Railway exact deployment operations](https://docs.railway.com/integrations/api/manage-deployments)
- เพิ่มกรอบรอการยืนยันผลเป็น **75s** โดยใช้นาฬิกา monotonic และ AbortSignal แต่ละ call (ปรับกรอบรวมได้ไม่เกิน 90s สำหรับ cleanup). Dashboard เดิมเห็น click→REMOVED **34.288s**; กรอบเดิมอาจจบก่อน. ตัวเลขนี้ไม่ใช่ SLA. ต้องเริ่ม cleanup ไว้ก่อน cutoff และแยกการ retire writer เป็นอีกทางหนึ่ง.
- Mode 1-probe จำกัด environment/service ให้ตรงกับที่ทดสอบผ่านมาแล้ว; ต้องใช้ Deployment ID ใหม่, ไม่รับ DB ref/role หรือ service ที่สอง. รัน: node --test *.test.cjs. 50/50 รวม env mismatch, scope drift, partial errors, no replay, concurrent call และ hard timeout.

## ขั้นจริงที่ยังไม่รัน

ขออนุมัติแยก **$0.05** สำหรับ **private Singapore 1 instance, ไม่เกิน 10 นาที, ไม่ต่อฐาน/ไม่เปิดเกม** ใช้ environment/service ที่ offline อยู่และ Deployment ID ใหม่. ไม่ใช้ allowance รอบ dashboard ที่ใช้แล้ว. ก่อนเริ่มให้ยืนยันเครดิต/cap 1 vCPU / 0.5 GB, pinned BusyBox เดิม, restart NEVER/process timeout 180s, no HTTP/TCP/volume/vars. เตรียม dashboard exact Remove เป็น fallback. สร้าง project token ชั่วคราวเฉพาะ environment นี้เมื่ออนุมัติ scope; ไม่ส่ง token ทางแชต/commit/log และเพิกถอนหลังจบ.

เกณฑ์: exact ID API ได้รับการยืนยันจาก provider, อ่าน exact REMOVED/0 active/routes/pending และตรวจ token ถูกเพิกถอนกับ Staging เดิมไม่เปลี่ยน. ถ้าต้องใช้ dashboard ให้ถือว่า fallback ผ่าน แต่ API ไม่ผ่านและไม่ deploy ซ้ำ. ไม่ลอง mutation กับ ID นอก scope. ไม่เปิด Free4 20/5 ก่อนอนุมัติใหม่/ตรวจ managed Session Pooler และ budget ของรอบนั้น.

รอบนี้ไม่เปลี่ยน Railway/Supabase/UI/main/Production/เงินจริง; ค่าใช้จ่ายเพิ่ม **$0**, ความคืบหน้า **79.20/87.35/55.37** คงเดิม.

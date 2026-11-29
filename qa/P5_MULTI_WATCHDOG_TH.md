# P5: ตัวคุมภายนอกตัด worker เกมที่หยุดตอบ (เฉพาะ Linux loopback)

ใช้ runtime เดิม `ac871876e45b3885de3ee8f6719e414c5073c5b8`, ชุด 20 สาย/5 ห้องและ cutoff จาก [checkpoint ก่อน](./P5_MULTI_CUTOFF_TH.md), PostgreSQL 17.12 ชั่วคราว, Auth จำลอง. รอทุกห้องทอยครบหนึ่งรอบ (20 durable receipts, 80 states) จากนั้นหยุด worker หนึ่งตัวด้วย SIGSTOP; JavaScript timer ใน process นั้นรันไม่ได้. Worker อีกตัวปิดที่ intake ตามปกติ. ไม่ Deploy และไม่มีค่าใช้จ่ายคลาวด์เพิ่ม.

- ตัวคุมเป็น process แยก ใช้เวลาฐาน marker; รับเฉพาะ PID ของ worker ลูกของ test harness เดียวกันและตรวจ start stamp กับ argv ก่อนส่งสัญญาณ. หลัง expiry ตัด PostgreSQL sessions ที่ตรงฐาน/บทบาท/application_name ของ worker ที่หยุด แล้วจึงส่ง SIGKILL เฉพาะ PID ที่ตรวจแล้ว ไม่ใช้รายการ PID กว้าง. Probe DB อีกสายคงอยู่เพื่อทดสอบว่าการเขียนใหม่ถูกปฏิเสธใน drain และหลัง expiry.
- ฝั่งปกติปิด TCP/WS ตามขั้นตอนปกติ (1001); สายบน worker ที่หยุดเสียการเชื่อมต่อ (1006) หลังตัวคุมตัด process. ไม่มี receipt เพิ่ม. หลังปิด ทั้งคู่ปฏิเสธ handshake ใหม่, ไม่มี scope session/rows ค้าง, sentinel คงเดิม. แยก absolute expiry จาก intake (+2s) ไม่ตีความว่าคนบน worker ค้างหลุดพร้อมคนฝั่งปกติ.
- นี้ **ไม่ใช่ hosted watchdog**: local ใช้ Linux PID, บัญชี PostgreSQL operator และการเชื่อมต่อ DB ที่ทำงานอยู่. ยังไม่ได้ทดสอบ network partition, DB unavailable, controller crash, orchestrator removal หรือ billing cutoff. Hosted ต้องแทน PID ด้วย deployment ID ที่ pin ชัด, มี deadman สำหรับ route/workload และ Database path แยกสิทธิ์, ผ่านการยืนยัน Session Pooler/ค่าใช้จ่ายก่อนรอบจริง. ไม่ใช้ตัวคุมนี้กับ process จริง.
- $0 เพิ่ม, ไม่เปลี่ยน UI v12, main, Railway, Supabase, Production หรือเงินจริง. ความพร้อมเปิดจริงคง **55.37%**; ไม่มี hosted 20/100/10K CCU เพิ่มจากการทดสอบนี้.

ทำซ้ำเหมือน [patch ก่อน](./P5_MULTI_CUTOFF_TH.md) แล้ว apply `P5_MULTI_WATCHDOG_QA.patch` เพิ่มสุดท้าย (ตรวจด้วย `git apply --check` ก่อน). บน Linux, dependency `pg` และ `ws` ตาม lockfile:
```sh
PGBIN=/path/to/pg17/bin NODE_PATH="$PWD/railway-runtime/node_modules" \
  LUCKY_QA_QUEUE_CASE=multi-watchdog LUCKY_QA_RX_MS=3 bash qa/p5-queue-int-d15/run-local.sh
```

### ผลที่ยืนยัน 29 พ.ย. 2026

**3/3** จาก cluster ใหม่ทุกรอบ. ตัวคุมตัด DB sessions ของ worker ค้างได้ **5/5 ในแต่ละรอบ** ก่อนตัด PID; สายสุดท้ายหลุด **519–538ms หลัง expiry**. Join→ครบทุกที่นั่ง **501–635ms**; roll→ครบจอ p95 **253–254ms** (n=20 room-turns/รอบ). Post-cutoff 0 writer sessions / 0 scoped artifacts, sentinel คงเดิม, ทุก cluster ถูกถอด. [ข้อมูลแยกรอบ](./P5_MULTI_WATCHDOG_RESULTS.json).

Regression โหมด cutoff ปกติผ่าน 1/1 หลังเพิ่ม watchdog: ปิดปกติ 20 สาย ไม่มี SIGKILL.

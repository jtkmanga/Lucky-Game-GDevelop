# P5: PostgreSQL ตัดธุรกรรมของเกมเองเมื่อค้างก่อน commit

ทดลองกับ runtime Lucky Game ที่ pin `ac871876e45b3885de3ee8f6719e414c5073c5b8`, Node 24.22.3, PostgreSQL 17.12 ชั่วคราวที่ loopback และ 2 listener / 4 UID จำลอง. ไม่แตะโค้ด runtime. ตั้ง `transaction_timeout=1200ms` เฉพาะบทบาท QA ในฐานใหม่ **ก่อน** เปิด session; อ่านค่า effective จาก connection ใหม่และตรวจว่า prepared transactions ไม่เปิด. PostgreSQL 17 มีตัวจำกัดอายุทั้ง transaction ซึ่งต่างจาก statement timeout. [เอกสาร PostgreSQL 17](https://www.postgresql.org/docs/17/runtime-config-client.html#GUC-TRANSACTION-TIMEOUT)

ทอยสองตาปกติผ่านครบทั้งสี่สาย (8 state packets). ตาที่สามใช้ QA hook รอ **หลัง** receipt INSERT สำเร็จและ **ก่อน** COMMIT: DB observer เห็น backend มี XID ใน `idle in transaction` แต่ยังอ่านได้ revision 2 / receipts 2. ไม่ส่งสัญญาณ terminate ก่อนเก็บผล; ตรวจ PostgreSQL FATAL `25P04`, PID ของ transaction หาย, ไม่มี receipt หรือตารางคะแนนเพิ่ม, revision ยัง 2, ไม่มี state packet ของตาที่สาม และห้อง sentinel ไม่เปลี่ยน. หลังเก็บหลักฐาน ปิดทั้งสี่ socket และสอง workers ตามปกติแล้วอ่านกลับ writer sessions 0; cluster/scratch ถูกถอด.

### ขอบเขต

- จำลองงานค้างก่อน COMMIT ไม่ได้ฆ่าโปรเซส runner ทั้งตัว. ตัวจับเวลาแก้เฉพาะ transaction ที่ค้าง ไม่ปิด listener/connection อื่นเอง. ตรวจผลเฉพาะ failure path นี้ ไม่ใช่การปิด scope ของทั้ง 5 ห้อง; การบันทึกสำเร็จแต่ acknowledgement หายต้องใช้การตรวจ receipt เดิม ไม่เล่นตาซ้ำ.
- Role default นี้เป็น safety net สำหรับ runtime ที่เชื่อถือได้ ไม่ใช่การบังคับเมื่อตัว writer แก้ session setting ได้. ก่อนเป็น hosted ต้องทดสอบค่า effective บน fresh Session Pooler connection ของบทบาทที่จะใช้จริงและพิสูจน์ absolute cutoff แยก: หยุดรับเขียนก่อนเส้นตายให้เหลืองบ transaction และเผื่อเวลาที่วัดในระบบจริง, ตัด session เฉพาะ scope อย่างอิสระ และตรวจ 0 session/0 pending artifacts. อย่านำ 1.2s ไปตั้งจริงจากข้อมูลนี้.
- Auth จำลองและการทดสอบอยู่ในเครื่องเท่านั้น. ไม่ Deploy, ไม่แตะ Railway/Supabase/Staging/main/Production/เงินจริง และเพิ่มค่าใช้จ่ายคลาวด์ $0. ความพร้อมเปิดจริงคง **55.37%**.

### วิธีรัน

บน disposable checkout ของ exact runtime ที่เตรียม lockfile dependencies และคัดลอก `qa/p5-capacity-ramp-d15/` จาก branch หลักฐาน: apply `qa/P5_PACED100_QA.patch`, `qa/P5_PACED100_INTEGRATION_QA.patch` และ `qa/P5_RUNNER_LOSS_QA.patch` ตามลำดับ (ตรวจ `git apply --check` ก่อนทุกไฟล์).
```sh
PGBIN=/path/to/pg17/bin NODE_PATH="$PWD/railway-runtime/node_modules" \
  LUCKY_QA_QUEUE_CASE=runner-loss LUCKY_QA_RX_MS=3 bash qa/p5-queue-int-d15/run-local.sh
```

### ผลที่ยืนยัน 29 พ.ย. 2026

**3/3** จาก PostgreSQL cluster ใหม่ทุกครั้ง. จากสังเกต receipt ค้างจนตรวจพบ timeout **1,200–1,201ms** จากการ poll local; ไม่ใช่ WAN latency หรือ guarantee. ทั้งสามรอบไม่มี phantom state / receipt ที่สาม / คะแนนเพิ่ม และไม่มี connection ค้างหลังเก็บกวาด. [ผลแยกรอบ](./P5_RUNNER_LOSS_RESULTS.json).

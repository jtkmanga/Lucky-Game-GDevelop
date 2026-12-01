# P5: เพิ่มโหลดในเครื่องถึง 1,000 ผู้เล่น / 250 ห้อง

**ผ่านการทดสอบแบบแบ่งระบบเป็น 10 ชุดในเครื่อง** (ไม่ใช่ผล Railway 1,000 คน): หนึ่งชุดคือ listener เกมจริง 2 process, PostgreSQL 17.12 ชั่วคราว 1 cluster, ผู้เล่นจำลองที่มี ticket 100 คน และห้อง Free4 จำนวน 25 ห้อง. รวม listener 20 ตัวและฐานชั่วคราวแยกกัน 10 ฐาน. โค้ดเกมคือ candidate ที่รวม feed projection, re-arm, next-clock และ timing frame; ไม่ได้แก้ค่าเพดานหรือทรัพยากร Staging จริง. ตัวควบคุมสร้าง WebSocket จริงบน loopback, ไม่ใช่ mock gameplay; ใช้ ticket ทดสอบ ไม่ใช่ Google OAuth.

| ขั้นที่ตรวจ | ห้องครบ 4 ที่นั่ง | เวลาเพิ่มชุดนี้จนพร้อม | Join → state แรก p95 เฉพาะผู้เล่นที่เพิ่ม |
|---|---:|---:|---:|
| 100 sockets | 25 | 2,228 ms | 892 ms |
| 300 sockets | 75 | 2,077 ms | 769 ms |
| 600 sockets | 150 | 2,251 ms | 924 ms |
| 1,000 sockets | 250 | 2,282 ms | 845 ms |

- เมื่อขึ้นถึง 1,000 sockets เฟสตรวจการเล่นและอ่าน DB ใช้ 21.676 s. ตรวจจำนวน sockets อย่างน้อยทุก 100 ms ในช่วงเล่น; ต่ำสุด 1,000 และไม่มี disconnect/error ที่ไม่ได้วางแผน. ทอยสองครั้งต่อห้อง: 500 คำสั่งได้เฟรมตรงกันครบสี่ที่นั่งและฐานยืนยัน **500 receipts = 500 revisions = 500 cap-counter increments**. เวลาส่งคำสั่งจนรับครบสี่ที่นั่ง p50/p95/p99/max **189/318/353/383 ms**. ไม่ใช่ workload หนึ่งชั่วโมงหรือ fixed 50 ops/s; เจาะจงพิสูจน์การขึ้นครบและเขียนจริงข้ามระบบย่อย.
- ตัวจำลองฝั่งเดียว RSS สูงสุดที่สุ่มวัด ≈ 103 MiB และ event-loop delay p99 22 ms; ไม่ใช่ RAM ของระบบทั้งหมด. ปิด listeners 20/20, ล้าง catalog ทั้ง 10 ฐานเป็น 0 schemas / 0 roles / 0 test sessions, เก็บ sentinel ฐานปกติจำลองครบ และหยุด PostgreSQL ชั่วคราวทั้งหมด.
- ใช้ [ผลดิบ](operator/cell-ramp-1k/results.json) และ [ตัวควบคุม loopback](operator/cell-ramp-1k/ramp.cjs). SHA256 listener `a70c98ad97c01ce1c1a43bff81ea95394640e9ff3af86722ff17674e93232485`, lease store `cae785ad9704d16d6dec0aa826c965a02fc23a065e820e888498f5505586aee7`, catalog prepare `5b4e9dbd2f8ffcc3af982e87045be41a3c2e111d003a6661b90cfb2dff0b0b2f`. รัน `operator/cell-ramp-1k/run.sh` ด้วย Node 24, PostgreSQL 17 bins (`PGBIN`), `NODE_PATH` ที่มี pg/ws จาก lock และกำหนด `LUCKY_LOCAL_RUNTIME` / `LUCKY_LOCAL_CATALOG` เป็นโฟลเดอร์ candidate ที่ประกอบแล้วกับ catalog จาก `67f8d64c`. สคริปต์สร้างฐาน disposable บน 127.0.0.1 เท่านั้น.
- **ไม่ใช้ topology นี้บน Railway**: การแยกฐาน 10 ชุดตัดการแย่ง DB, pool, queue และ receipt lock ระหว่างชุด. งานถัดไปคือทดสอบแบบแชร์ฐานเดียวและ pool จำกัดโดยเริ่มที่จำนวน listener ที่อยู่ใน [งบการเชื่อมต่อ](SESSION_POOL_BUDGET_1K_TH.md), ตรวจ checkout, queue/relay และ cap ภายใต้ routing ที่กระจุก ก่อนเสนอขอบเขตและวงเงิน Railway ใหม่. ไม่ทดสอบ 100 คนบนโฮสต์ซ้ำ. UI v12 / Production / ระบบเงินจริงไม่เปลี่ยน, **$0 เพิ่ม**, P0–P6 ไม่เปลี่ยน (ไม่ใช่ hosted proof).

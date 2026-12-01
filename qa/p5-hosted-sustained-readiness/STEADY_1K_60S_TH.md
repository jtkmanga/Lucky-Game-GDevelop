# P5: 1,000 ผู้เล่นบนฐานเดียว ทดสอบต่อเนื่อง 60 วินาที

**ผ่านช่วงเล่นในเครื่อง** ด้วย PostgreSQL 17.12 ฐานเดียว, Free4 250 ห้อง, 5 listeners × pool 2, candidate เดียวกับ [การตรวจ Roll readiness](ROLL_READY_1K_TH.md). WebSocket เกมจริงบน loopback, ticket ทดสอบ, ไม่ใช้ Google OAuth/Railway/Supavisor. ระยะนี้จงใจตรวจ steady play ไม่ใช่ soak หนึ่งชั่วโมงหรือหนึ่งวัน.

- **ความครบของงาน:** แต่ละห้องมีหนึ่งโอกาสทุก 5 วินาที รวม 3,000 โอกาส ส่งครบ 3,000 หรือ 50/s ตามตาราง. สำเร็จในหน้าต่าง 60 วินาที **2,991/3,000 (99.70%)**; อีก 9 ครั้งส่งก่อน cutoff และสำเร็จในช่วงรอผลหลัง cutoff. ไม่ข้ามเพราะห้องไม่พร้อมหรืองานค้าง, ไม่พบคำสั่งผิดพลาด, WebSocket เปิด 1,000 สายตลอดตัวอย่าง 60 จุด (ประมาณทุก 1 วินาที) และไม่มีเหตุการณ์ socket ปิดก่อนจบ. DB ยืนยัน **3,000 rolls = receipts = revisions = ตัวนับ**; 0 timeout, 0 wins/rematches. ยังไม่ได้วัดผลจากการจบเกมและเปิดห้องใหม่จำนวนมาก.
- **ความหน่วง:** จากส่งจนได้ผลครบ 4 ที่นั่ง p50/p95/p99/max = **256/352/379/435 ms** (รวม 9 ผลในช่วงรอ); event loop ของตัวส่ง p99 23 ms. ฐานเห็น writer สูงสุด 10 sessions; 12,102 pool checkouts ในหน้าต่างพร้อมรอผล, 0 checkout errors. p95 checkout แบบสะสมรวม ramp อยู่ระหว่าง 5.86–9.24 ms ตาม listener; ไม่ใช่เวลา query.

| ทรัพยากร | ที่วัดได้ |
|---|---:|
| PostgreSQL → game listeners, protocol bytes บน socket | 58,651,140 bytes |
| Game listeners → PostgreSQL, protocol bytes บน socket | 40,954,123 bytes |
| Game listeners → players, payload WebSocket | 21,423,057 bytes / 34,013 frames |
| ส่วนของ payload ข้างบนที่ใช้ยืนยันพร้อมทอย | 2,229,148 bytes / 22,044 frames (~10.4% ของ bytes) |
| Database และขนาดตารางใน scope เพิ่ม | 7,725,056 bytes |
| WAL ตามตำแหน่ง LSN | 14,457,656 bytes |

PostgreSQL และขนาด DB วัดจากก่อนเล่นถึงหลังรอผลขอบหน้าต่าง; WebSocket นับเฉพาะ payload ที่ runner รับภายใน 60 วินาที ไม่รวม framing, TLS, TCP/IP, retry หรือ provider. WAL เป็นจำนวนที่เขียนเพิ่ม ไม่ใช่พื้นที่ WAL คงค้าง. ตัวเลขนี้ไม่ใช่ egress ตามใบแจ้งหนี้ Supabase และไม่ควรคูณเป็นต้นทุนรายเดือนจากการวัดนาทีเดียว. สัดส่วน payload ของสัญญาณพร้อมทอยมาจากเส้นทาง WebSocket ไม่ใช่ส่วนของ egress PostgreSQL. ปิด listeners 5/5 ล้าง scope เป็น 0 และเก็บ sentinel ปกติไว้.

**ขั้นถัดไป:** ใช้ [ข้อมูลดิบ](operator/steady-1k-60s/results.json) ตรวจว่า traffic PostgreSQL มาจากผล remote-room feed ในช่วงที่ state เปลี่ยนและไม่เปลี่ยนเท่าไร; จากนั้นวัดในรอบที่ยาวพอให้จบ/เริ่มเกมใหม่จำนวนมากและตัดสินใจว่าจะลดภาระช่องทางใดก่อนกำหนดงบ Railway. รัน [ตัวทดสอบ](operator/steady-1k-60s/ramp.cjs) + preload/run.sh จากโฟลเดอร์เดียวกันโดยชี้ไปที่ profile local จาก [ROLL_READY_1K_TH.md](ROLL_READY_1K_TH.md). ไม่มีค่าใช้จ่ายเพิ่ม, ไม่แตะ Production, ระบบเงินจริง, หน้าตา v12 หรือ Staging ที่เปิดอยู่. ยังไม่ใช่ผล hosted 1,000/10,000 คน; P0–P6 คงเดิม.

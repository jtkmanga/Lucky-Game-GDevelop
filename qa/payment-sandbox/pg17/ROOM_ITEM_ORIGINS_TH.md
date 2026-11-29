# P3: จากสิทธิ์ตามคำสั่งซื้อ Sandbox ถึงสถานะไอเทมของห้อง

หลักฐานแยก local เท่านั้น ใช้ PostgreSQL 17.12 และ ledger SQL เดิม ไม่เปลี่ยน guard หรือโค้ดเกมที่ Deploy. Runtime modules และ SQL ตรึง blob จาก [Integration](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/bbefbd63a50c5cb742827edf3ec0d676978f85ef). Runner ตรวจ blob ของ source ที่ใช้ตรงกับ `room-item-source-pins.json`.

```sh
LUCKY_PG17_BIN=/absolute/pg17/bin \
LUCKY_ORIGIN_GAME_CHECKOUT=/absolute/checkout-at-bbefbd63 \
NODE_PATH=/absolute/existing-runtime/node_modules \
node --test qa/payment-sandbox/pg17/room-item-origin-bridge.test.cjs
```

- เปิดฐานชั่วคราวเฉพาะ loopback ด้วย SCRAM. Role อ่านเฉพาะฟังก์ชันคืน Boolean ตามลำดับผู้เล่นสี่คน ใช้เวลาฐานจุดเดียวและรายการจับคู่ fixture UUID เท่านั้น. อ่านออเดอร์/ตาราง mapping หรือเขียนสิทธิ์ไม่ได้; ฟังก์ชันไม่คืนข้อมูลเมื่อไม่ได้อยู่ในธุรกรรม read-only. Store ของเกมใช้ connection ทดสอบแต่ใช้ INSERT, load, fenced turn และ lease transfer ของโค้ดที่ตรึงจริง.
- ผล **3/3** cluster ใหม่: สอง origin ของเกราะให้เกราะ 1 ครั้งต่อห้อง; คืนออเดอร์แรกยังมีเกราะในห้องใหม่; คืนออเดอร์ที่สองห้องใหม่ไม่มีเกราะ แต่ ×2 แยกยังอยู่. ห้องเดิมรับช่วง lease epoch 2 แล้วอ่านเกราะที่ใช้ไปแล้วจาก revision 1 โดยไม่อ่านสิทธิ์ซ้ำ. อีกห้องที่ไม่ได้ใช้เกราะยังมี snapshot เดิม. Fixture landing ใช้ตัววางผลไอเทมเดิม; ทดสอบการคำนวณ ×2 ได้ 20 ไม่ได้เขียนคะแนน ×2 หรือทดสอบ UI ซ้ำ.
- ปฏิเสธ 5 กรณีที่ roster ขาด/ซ้ำ/สลับ/ไม่รู้จัก/ไม่ยืนยัน โดยไม่ insert ห้อง. ใช้ผลที่ commit แล้วจริง ไม่ใช่ mock read. เวลารวม test body **772–870ms** ต่อ cluster (n=3) ไม่ใช่ latency ต่อ join หรือ hosted. ล้าง cluster ครบ.
- ยังไม่ mount gameplay adapter, ยืนยัน Google, เปิด provider, ส่งเงินจริง, เปลี่ยน Supabase/Railway/Production/UI v12 หรือรวม main. นโยบาย refund/expiry ระหว่างเล่นยังไม่เปิดใช้จริง. เพิ่มค่าใช้จ่าย **$0**.

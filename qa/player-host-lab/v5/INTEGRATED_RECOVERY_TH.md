# Hybrid P2P: heartbeat + ตาเกม + การกู้คะแนนในแล็บ

**ผ่านเฉพาะแล็บ 2/2 เกมเต็ม และ 2/2 กรณี heartbeat**; ต่อจาก [หลักฐาน socket 10K](../v4/CONTROL_PLANE_TH.md) ไม่รัน 10K idle ซ้ำ. ใช้กติกาเดิม blob `e5436edac8fe597b726a166e7fcd08df09a73bd8` ที่ตรงกับ GitHub ก่อนรัน. ทดสอบจริงผ่าน WebRTC DataChannel แบบ direct, TLS WebSocket และ PostgreSQL 17.12 แบบใช้แล้วทิ้ง ทั้งหมดบน loopback. ไม่ใช้ STUN ภายนอก, Railway, Supabase หรือเครือข่ายมือถือจริง. ไม่มี UI/Production update.

## สิ่งที่ตรวจรับ

- Free4 สองเกมอิสระ เกมละ 65 ตาที่ authority ยืนยัน. ตา 1–7 ส่งผ่าน DataChannel ให้ครบ; ตา 8 authority ยืนยันแล้วแต่ Host ขาดก่อนกระจาย. Host ใหม่รับ epoch 2 โดยคง revision 8. ทั้งสี่ที่นั่งกู้ snapshot ผ่าน WSS ที่ผูกกับ claim ของที่นั่ง แล้วเล่น 57 ตาจนจบผ่าน WSS. ตาเก่าใน epoch เดิมไม่ทับสถานะที่กู้แล้ว; ตรวจสถานะตรงกับ authority หลังทุกตาที่ส่งครบ.
- **Rollback ก่อน COMMIT** และ **COMMIT สำเร็จแต่คำตอบหาย** อย่างละหนึ่งเกม. ไม่แสดงผลชนะก่อน authority ยืนยัน. Writer ต่อ PostgreSQL ใหม่แล้วส่งผลเดิมซ้ำ ไม่ทอยใหม่: ได้ผลเกม 1 รายการและ **+10 ครั้งเดียวต่อเกม**. หลัง restart PostgreSQL และ Node readback พบทั้งสองรายการและใบรับผลมีลายเซ็นที่ตรวจได้. ไม่ทดสอบการกู้เกมกลางแมตช์หลัง Railway process ล่ม; รอบนี้กู้กลางแมตช์กรณี Host ผู้เล่นหลุด และกู้ผลจบเกมกรณี DB เปลี่ยนการเชื่อมต่อ/รีสตาร์ต.
- heartbeat กระจาย 4 กลุ่มห่าง 40ms ใน fixture, lease 680ms; ไม่ใช่ค่าที่อนุมัติสำหรับระบบจริง. ทั้งสองเกม ping/pong 28/28 ต่อเกม, refresh error 0. Unit checks ยืนยันการตอบช้าข้ามหนึ่งรอบไม่สร้างคิวเพิ่ม และยืนยันการหมดอายุ/ปิด socket ไม่ต่อ lease.

| วัดบน loopback | คำตอบ COMMIT หาย | Rollback |
|---|---:|---:|
| Host หลุดจนเล่นต่อได้ | 671.91 ms | 681.64 ms |
| p95 ส่งตาครบทาง P2P (7 ตาต่อเกม) | 12.05 ms | 7.62 ms |
| p95 ส่งตาครบทาง WSS (57 ตาต่อเกม) | 2.41 ms | 3.35 ms |
| Event-loop p99 | 12.53 ms | 11.03 ms |
| CPU รวม process ทดสอบ (รวมฝั่งจำลองผู้เล่น ไม่รวม PG) | 218.92 ms | 187.32 ms |
| RSS ท้ายรอบ (รวมฝั่งจำลองผู้เล่น) | 84.8 MB | 96.9 MB |

รวมค่า TLS ที่ผ่าน local proxy ช่วงวัด **33,831 B ขาลง / 5,004 B ขาขึ้นต่อเกม** รวม reconnect/handshake, fallback แบบทุกที่นั่งหลัง Host หลุด และ snapshot รวม 4 ชุดต่อเกม; ไม่ใช่ปริมาณปกติต่อเกมบน Railway. Writer ไม่มีไบต์ PG เพิ่มก่อนตาจบ. **ค่าใช้จ่ายใหม่ $0**, ยังใช้เป้าหมาย 447 บาท/เดือน แต่ไม่นำ fixture ที่เร่งเวลาไปประมาณค่าใช้จ่ายจริง. ยังไม่ยืนยัน 10K เล่นต่อเนื่องหรือ 24h. ไม่มีการวัดภาษี/โควตาจริงใหม่.

## ถัดไป
แยกค่าเวลาตรวจสุขภาพ WSS ออกจากเวลาสลับ Host แล้วทดสอบเมื่อเน็ตขาดแบบไม่ส่ง close, มี latency แปรผันหรือพักแอป โดยคงความถูกต้อง epoch/คะแนนก่อนขยาย QA หลายห้องและมือถือจริง. Private Railway ยัง HOLD ตาม status: ไม่ขยายการทดสอบที่มีค่าใช้จ่ายโดยใช้เป้าหมายรายเดือนแทนวงเงินอนุมัติ.

```sh
# Node 24, openssl, PostgreSQL 17; ตั้ง PGBIN และ LUCKY_RULES_PATH.
# ใช้ ws, pg และ werift ที่ติดตั้งไว้ หรือกำหนด LUCKY_WS_PATH, LUCKY_PG_PATH, LUCKY_WERIFT_PATH.
node --test heartbeat.test.mjs
bash run.sh
```

[ผลดิบ](evidence.jsonl) · [ผลทดสอบ heartbeat](heartbeat.tap)

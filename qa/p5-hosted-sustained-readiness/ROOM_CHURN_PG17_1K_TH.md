# Lucky Game: พื้นที่ PostgreSQL จากการต่อ lease และบันทึกการเล่น

รัน PostgreSQL 17.12 แบบชั่วคราวบน loopback กับ catalog และ `room-lease-store.cjs` [จาก SHA `67f8d64c`](https://github.com/jtkmanga/Lucky-Game-GDevelop/commit/67f8d64ca94522d61db7fbedd3684d545a08f18f) ที่เทียบ SHA-256 แล้ว ใช้สิทธิ์ writer จำกัดขอบเขตเดิม ห้องเล่น 25 ห้อง ผู้เล่นจำลอง 100 คน สลับ 3 หน้าต่างต่อ lease อย่างเดียวกับ 3 หน้าต่างต่อ lease พร้อมทอยลูกเต๋า (สองช่วงทำต่อกัน ไม่ใช่สองฐานแยก) ทอยตามกติกาจริงด้วยลำดับที่กำหนดและตั้งต้น 5 ห้องใกล้จบเพื่อวัดการเริ่มห้องใหม่ ไม่ผ่านเครือข่ายเกมหรือ relay

| ช่วงในเครื่อง | UPDATE ห้อง | HOT | WAL ที่เพิ่มจาก LSN | Dead tuples โดยประมาณ ณ ปลายช่วง |
| --- | ---: | ---: | ---: | ---: |
| ต่อ lease อย่างเดียว 3 × 250 | 750 | 0 | 828,592 ไบต์ | 750 |
| ต่อ lease 750 + ทอย 1,500 | 2,250 | 0 | 5,958,080 ไบต์ | 3,000 รวมช่วงแรก |

- ผ่าน 1/1: หลังทอยมี 25 ห้องที่กำลังเล่น, จบและเปิดห้องใหม่ 5 ครั้ง, รางวัลชนะ +10 จำนวน 5, receipt/ผลรวม revision/ตัวนับตรงกันที่ 1,500. วิธีวัดไม่ได้ใช้ identity จริง ไม่ได้วัด relay หรืออัตรา rematch ของผู้เล่นจริง และไม่ได้แก้ index หรือเงื่อนไข lease
- `rooms` รวมดัชนีและ TOAST จาก 131,072 → 638,976 → 1,703,936 ไบต์; `turn_receipts` 24,576 → 2,465,792 ไบต์. ดัชนีห้องรวมจาก 57,344 → 417,792 ไบต์ก่อน vacuum
- WAL ที่เพิ่มจาก LSN ไม่เท่ากับพื้นที่เก็บไฟล์จริง: ไฟล์ segment ที่คงอยู่จาก 16 → 32 MiB. WAL ต่างกันตาม checkpoint; หน้าต่างแรกของแต่ละช่วงมี full-page images 11 / 30 จากตัวนับในเครื่อง. ค่าตัวนับ WAL และค่า LSN แยกไว้ใน [JSON](room-churn-pg17.json) และไม่ใช่ค่าใช้จ่ายของผู้ให้บริการ
- ไม่พบ autovacuum ในการรันสั้น ~5 วินาที ค่าเริ่ม `autovacuum_naptime=1min`. หลัง `VACUUM (ANALYZE)` ในเครื่อง dead estimate ลด 3,000 → 0 แต่ heap ไม่หด (1,253,376 ไบต์) และขนาดดัชนีรวมเพิ่มเป็น 475,136. ไม่ตีความว่า managed autovacuum ตามไม่ทัน หรือว่าพื้นที่ใช้ซ้ำไม่ได้
- ดัชนีกู้ห้องมีทั้ง `lease_until` และ `updated_at`: การเขียนที่เปลี่ยนค่าเหล่านี้เข้าข่ายไม่ใช่ [HOT ของ PG17](https://www.postgresql.org/docs/17/storage-hot.html). แบบอ้างอิง 250 ห้องที่ live ต่อเนื่องและต่อ lease ทุก 10 วินาทีโดยไม่มีเวลารอ = ~90,000 renewals ต่อชั่วโมง; +173,170 turns จากคูณสิบของ 17,317 turns ระหว่างช่วงเล่นของรอบ 100 คน = ~263,170 UPDATE ห้อง/ชม. (+52%) เป็นตัวนับงานอ้างอิง ไม่ใช่การวัดและไม่ควรคูณ WAL/ไบต์ทดสอบไปเป็นพื้นที่รายวันจริง

## รันซ้ำ

ใช้ checkout ที่มี commit pinned ด้านบนและใช้ package versions จาก `private-sgsoak-dist/package-lock.json`. ตั้ง `NODE_PATH` ให้ชี้ไปยัง dependencies จาก lockfile ถ้า `pg` ยัง resolve ไม่ได้. เมื่อ port 55581 ถูกใช้ ให้เลือก port loopback อื่นผ่าน `LUCKY_CATALOG_PORT`.

```sh
pin=/path/to/checkout-at-67f8d64c
PGBIN=/path/to/pg17/bin PINNED_CATALOG_DIR="$pin/qa/p5-private-sgsoak/catalog" \
  LUCKY_REHEARSAL_RUNTIME="$pin/private-sgsoak-dist" \
  bash qa/p5-hosted-sustained-readiness/operator/room-churn/run-room-churn.sh
```

ขั้นถัดไป: วัด local windows ตามจังหวะจริงที่นานพอให้ autovacuum ทำงาน และแยกสัดส่วน WAL/TOAST สำหรับ rematch/relay. เก็บแผนและความหน่วง lookup ตอน restart และ resume ที่ตรวจสิทธิ์ เมื่อมีห้องจบสะสม ก่อนพิจารณาแก้ recovery index. ผลนี้ไม่เพิ่มค่าใช้จ่าย ไม่แตะ hosted/Production ไม่เปลี่ยน UI หรือคะแนนความพร้อม และไม่ยืนยันขนาด 1,000/10,000 คน

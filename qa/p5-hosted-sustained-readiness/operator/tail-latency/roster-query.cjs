'use strict';
// Collect GIN candidates once per batch, not an ORDER/LIMIT scan per UID.
// PostgreSQL room status/RLS and exact verified-UID membership remain.
const SQL=`
WITH input AS MATERIALIZED (SELECT uid FROM unnest($1::uuid[]) i(uid)),
 candidates AS MATERIALIZED (
 SELECT r.room_id,r.seats,r.created_at
 FROM lg_p5p_game.rooms r
 WHERE r.status='playing' AND r.seats @> ANY(
   ARRAY(SELECT jsonb_build_array(jsonb_build_object('uid',i.uid::text)) FROM input i)::jsonb[])
 ),
 recent AS (
 SELECT DISTINCT ON (i.uid) i.uid,c.room_id
 FROM candidates c CROSS JOIN LATERAL jsonb_array_elements(c.seats) s(seat)
 JOIN input i ON i.uid::text=s.seat->>'uid'
 ORDER BY i.uid,c.created_at DESC
 )
SELECT i.uid,r.room_id FROM input i LEFT JOIN recent r USING(uid)`;
module.exports={SQL};

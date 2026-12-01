"""Optional local follow-up: share one exact room scan in the locked registration batch."""
from pathlib import Path
import sys
p=Path(sys.argv[1])/'backend/railway/shared-free-queue.cjs';s=p.read_text()
a="""    ), prior AS MATERIALIZED (
      SELECT i.uid,(count(r.room_id))::int AS n,(array_agg(r.room_id) FILTER(WHERE r.room_id IS NOT NULL))[1] AS room_id
      FROM input i LEFT JOIN LATERAL (
        SELECT room_id FROM lg_p5p_game.rooms WHERE status='playing'
          AND seats @> jsonb_build_array(jsonb_build_object('uid',i.uid::text)) LIMIT 2
      ) r ON true GROUP BY i.uid
    ), clear_stale_seat AS ("""
b="""    ), candidates AS MATERIALIZED (
      SELECT r.room_id,r.seats FROM lg_p5p_game.rooms r
      WHERE r.status='playing' AND r.seats @> ANY(
       ARRAY(SELECT jsonb_build_array(jsonb_build_object('uid',i.uid::text)) FROM input i)::jsonb[])
    ), memberships AS MATERIALIZED (
      SELECT DISTINCT i.uid,c.room_id
      FROM candidates c CROSS JOIN LATERAL jsonb_array_elements(c.seats) s(seat)
      JOIN input i ON i.uid::text=s.seat->>'uid'
    ), prior AS MATERIALIZED (
      SELECT i.uid,count(m.room_id)::int AS n,(array_agg(m.room_id) FILTER(WHERE m.room_id IS NOT NULL))[1] AS room_id
      FROM input i LEFT JOIN memberships m USING(uid) GROUP BY i.uid
    ), clear_stale_seat AS ("""
assert s.count(a)==1
p.write_text(s.replace(a,b))

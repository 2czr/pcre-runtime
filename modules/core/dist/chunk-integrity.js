// A 112-character piece consists of 96 new characters and the first
// 16 characters of the next piece. PostgreSQL text offsets, like Array.from,
// count Unicode code points. Check every overlap and reconstruct once instead
// of decompressing and scanning the entire original at every offset.
export const layout = `
  ch.position=(ch.seq-1)*96 AND
  CASE WHEN ch.following IS NULL
       THEN char_length(ch.part) BETWEEN 1 AND 96
       ELSE char_length(ch.part)>=96 AND substr(ch.part,97) COLLATE "C"=ch.following
  END`;
export const assembled = `string_agg(left(ch.part,96),'' ORDER BY ch.position)`;
// For a single, already scoped original o. Keep the caller's RLS and snapshot.
export const orderedChunks = `
  SELECT c.c,c.part,c.position,row_number() OVER w AS seq,
         lead(left(c.part,16)) OVER w AS following
  FROM chunk c WHERE c.r=o.r AND c.l=o.l
  WINDOW w AS (ORDER BY c.position)`;

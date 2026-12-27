export declare const layout = "\n  ch.position=(ch.seq-1)*96 AND\n  CASE WHEN ch.following IS NULL\n       THEN char_length(ch.part) BETWEEN 1 AND 96\n       ELSE char_length(ch.part)>=96 AND substr(ch.part,97) COLLATE \"C\"=ch.following\n  END";
export declare const assembled = "string_agg(left(ch.part,96),'' ORDER BY ch.position)";
export declare const orderedChunks = "\n  SELECT c.c,c.part,c.position,row_number() OVER w AS seq,\n         lead(left(c.part,16)) OVER w AS following\n  FROM chunk c WHERE c.r=o.r AND c.l=o.l\n  WINDOW w AS (ORDER BY c.position)";

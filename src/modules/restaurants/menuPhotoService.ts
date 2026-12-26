import { randomUUID } from "node:crypto";
import { pool } from "../../config/database.js";
import { Errors } from "../../utils/errors.js";
import { convertMenuPhoto } from "./photoEncoding.js";
import { photoUrl } from "./photoUrl.js";

export async function saveMenuPhoto(restaurantId: string, itemId: string, input: Buffer, contentType: string) {
  const { rowCount } = await pool.query("SELECT 1 FROM menu_items WHERE id=$1 AND restaurant_id=$2 AND active", [itemId, restaurantId]);
  if (!rowCount) throw Errors.notFound("Menu item");
  const webp = await convertMenuPhoto(input, contentType);
  const revision = randomUUID();
  const result = await pool.query(
    `INSERT INTO menu_item_photos(menu_item_id,revision,webp)
     SELECT id,$3,$4 FROM menu_items WHERE id=$1 AND restaurant_id=$2 AND active
     ON CONFLICT (menu_item_id) DO UPDATE SET revision=EXCLUDED.revision,webp=EXCLUDED.webp,updated_at=now()
     RETURNING revision`, [itemId, restaurantId, revision, webp]);
  if (!result.rowCount) throw Errors.notFound("Menu item");
  return { photo_url: photoUrl(itemId, revision) };
}

export async function deleteMenuPhoto(restaurantId: string, itemId: string) {
  const result = await pool.query(
    "DELETE FROM menu_item_photos p USING menu_items m WHERE p.menu_item_id=m.id AND m.id=$1 AND m.restaurant_id=$2 AND m.active",
    [itemId, restaurantId]);
  if (!result.rowCount) throw Errors.notFound("Menu photo");
}

export async function readMenuPhoto(itemId: string, revision: string) {
  const { rows: [photo] } = await pool.query<{ webp: Buffer }>(
    `SELECT p.webp FROM menu_item_photos p JOIN menu_items m ON m.id=p.menu_item_id
     JOIN account_credentials c ON c.actor_id=m.restaurant_id AND c.approval_status='approved'
     WHERE p.menu_item_id=$1 AND p.revision=$2 AND m.active`, [itemId, revision]);
  if (!photo) throw Errors.notFound("Menu photo");
  return photo.webp;
}

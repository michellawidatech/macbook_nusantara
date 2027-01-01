/**
 * The shop's own address and telephone (owner, 2026-10-21), printed on the
 * faktur and — since 2026-10-28 — in the line that confirms a reservation.
 * Constants rather than Settings, because Settings' address and contact
 * still hold seeded demo text, and a customer who goes where the paper (or
 * the chat) says must reach the shop.
 */
export const SHOP_ADDRESS =
  "Ruko Sorrento Place, Grande West Blok B No.32, Curug Sangereng, Kelapa Dua, Tangerang Regency, Banten 15811";
export const SHOP_PHONE = "0858-8842-9991";
/**
 * The shop on Google Maps, the owner's own link (approved answer,
 * 2026-09-18). Sent with the address every time (owner, 2026-12-27:
 * *"whenever someone asks for address, please always send the google map
 * link"*).
 */
export const SHOP_MAPS_URL = "https://share.google/yOT50VB76MVqPLBMB";

export interface Snapshot {
  title: string;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: unknown;
}

export interface InvalidationItem {
  pair_id: string;
  query_text: string;
  product_id: string;
  prev_grade: number | null;
  current_snapshot: Snapshot;
  previous_snapshot: Snapshot | null;
  changed_fields: string[];
}

/** i18n leaf keys for the comparable product fields, shared by the queue
 * cards/table and the snapshot comparison panel. */
export const FIELD_LABEL_KEYS: Record<string, string> = {
  title: "fieldTitle",
  category: "fieldCategory",
  price: "fieldPrice",
  image_url: "fieldImage",
  attrs: "fieldAttrs",
  product_id: "fieldProductId",
};

export function fieldLabelKey(field: string): string | undefined {
  return FIELD_LABEL_KEYS[field];
}

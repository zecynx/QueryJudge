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

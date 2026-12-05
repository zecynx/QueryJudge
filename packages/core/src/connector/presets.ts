// Preset request templates + response mappings for the three search source
// types (M6 Task 4). GET /api/search-source-templates returns these so the
// frontend can pre-fill the create form; the field paths are sensible common
// names (id/title/category/image_url/price) that users adjust to their own
// index/document shape.
//
// items-path convention: the path points at the results array; a trailing
// [*] returns the array itself (see resolvePath), so `$.data` and `$.data[*]`
// are equivalent — the presets use the explicit `[*]` form.

import type { RequestTpl, ResponseMap } from "./rest";

export interface SearchSourcePreset {
  type: "generic" | "elasticsearch" | "solr";
  name: string;
  request_tpl: RequestTpl;
  response_map: ResponseMap;
}

export const SEARCH_SOURCE_PRESETS: SearchSourcePreset[] = [
  {
    type: "generic",
    name: "Generic REST",
    // GET with the query text and size as query params; results live in a
    // top-level `data` array (adjust items to `$.results[*]` etc. as needed).
    request_tpl: {
      method: "GET",
      path: "",
      headers: {},
      query_params: { q: "{{query}}", size: "{{size}}" },
      body: null,
    },
    response_map: {
      items: "$.data[*]",
      fields: {
        product_id: "$.id",
        title: "$.title",
        category: "$.category",
        image_url: "$.image_url",
        price: "$.price",
      },
    },
  },
  {
    type: "elasticsearch",
    name: "Elasticsearch",
    // POST a match query. The body uses {{query_json}} (JSON-escaped, no
    // surrounding quotes) so any query text keeps the body valid JSON —
    // raw {{query}} would break on `"` or `\`.
    request_tpl: {
      method: "POST",
      path: "/_search",
      headers: {},
      query_params: {},
      body: '{"size": {{size}}, "query": {"match": {"title": "{{query_json}}"}}}',
    },
    response_map: {
      // Hits carry the document under `_source`.
      items: "$.hits.hits[*]",
      fields: {
        product_id: "$._source.id",
        title: "$._source.title",
        category: "$._source.category",
        image_url: "$._source.image_url",
        price: "$._source.price",
      },
    },
  },
  {
    type: "solr",
    name: "Solr",
    // GET /select with q/rows; `wt: json` asks Solr for a JSON body.
    request_tpl: {
      method: "GET",
      path: "/select",
      headers: {},
      query_params: { q: "{{query}}", rows: "{{size}}", wt: "json" },
      body: null,
    },
    response_map: {
      items: "$.response.docs[*]",
      fields: {
        product_id: "$.id",
        title: "$.title",
        category: "$.category",
        image_url: "$.image_url",
        price: "$.price",
      },
    },
  },
];

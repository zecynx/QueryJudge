// Prompt-template core for LLM annotation (M7).
//
// Pure text functions — no I/O. Templates use the same `{{var}}`
// placeholder convention as the search connector (exact match, unknown
// placeholders left untouched) so template authors learn one syntax.

const PLACEHOLDER_RE = /\{\{([^{}]+)\}\}/g;

/**
 * Replaces `{{name}}` placeholders with vars[name]. Exact match — the name
 * is NOT trimmed (`{{ q }}` looks up a variable literally named " q ") — and
 * unknown placeholders are left untouched so templates may carry literal
 * `{{...}}` text. Values are substituted raw (no encoding).
 */
export function renderPrompt(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(PLACEHOLDER_RE, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : match,
  );
}

/**
 * Chinese grading-scale description injected as {{grading}}. Level counts
 * 2-5 are supported; anything else throws so a misconfigured project fails
 * loudly at prompt-build time instead of sending the model a vague scale.
 */
export function gradingDescription(levels: number): string {
  switch (levels) {
    case 2:
      return "0=无关, 1=相关";
    case 3:
      return "0=无关, 1=部分相关, 2=完全相关";
    case 4:
      return "0=无关, 1=边缘相关, 2=相关, 3=完全相关";
    case 5:
      return "0=无关, 1=边缘相关, 2=部分相关, 3=相关, 4=完全相关";
    default:
      throw new Error(
        `Unsupported grading levels: ${levels} (expected 2-5)`,
      );
  }
}

// Default annotation prompt (Chinese). The last line pins the output
// contract — a single JSON object and nothing else — which
// parseAnnotateResponse (./provider.ts) enforces. Variables:
// {{query}} {{title}} {{category}} {{price}} {{attrs}} {{grading}} {{max_grade}}
export const DEFAULT_PROMPT_TEMPLATE = `你是一名搜索相关性评估专家。请评估下列商品对该查询的相关程度。

查询：{{query}}
商品标题：{{title}}
商品类目：{{category}}
商品价格：{{price}}
商品属性：{{attrs}}

评分标准：{{grading}}

请只输出一个 JSON 对象，不要输出任何其他内容：{"grade": <0 到 {{max_grade}} 之间的整数>, "reason": "<一句话理由>", "confidence": <0 到 1 之间的小数，表示你对该评分的把握>}`;

/** Everything needed to render an annotation prompt for one query-product pair. */
export interface AnnotateContext {
  query: string;
  product: {
    title: string;
    category: string | null;
    price: string | null;
    attrs: unknown;
  };
  levels: number;
}

/**
 * Builds the template variable set from an annotation context. Null
 * category/price render as empty strings; attrs is JSON-serialized
 * (undefined/null → "null"); max_grade is levels - 1 (grades are 0-based).
 */
export function buildAnnotateVars(
  ctx: AnnotateContext,
): Record<string, string> {
  return {
    query: ctx.query,
    title: ctx.product.title,
    category: ctx.product.category ?? "",
    price: ctx.product.price ?? "",
    attrs: JSON.stringify(ctx.product.attrs ?? null),
    grading: gradingDescription(ctx.levels),
    max_grade: String(ctx.levels - 1),
  };
}

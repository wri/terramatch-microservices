import { camelCase, escape } from "lodash";
import { DefaultTreeAdapterMap, parseFragment } from "parse5";

// Use an untranslated template key, never the job name or rendered user data.
export function emailCampaign(templateKey: string) {
  return camelCase(templateKey.replace(/\.(body|subject)(?=-|$)/, ""));
}

export function emailLink(link: string, frontEnd: string, campaign: string) {
  const base = URL.parse(frontEnd);
  if (base == null || !["http:", "https:"].includes(base.protocol)) return link;

  const url = URL.parse(link, base);
  if (url == null || url.origin !== base.origin || url.protocol !== base.protocol) return link;
  if (campaign.length > 0) {
    url.searchParams.set("utm_source", "terramatch");
    url.searchParams.set("utm_medium", "email");
    url.searchParams.set("utm_campaign", campaign);
  }
  return url.href;
}

// Edit only href attributes. Serializing the entire fragment can change email markup.
export function trackBodyLinks(html: string, frontEnd: string, campaign: string) {
  if (!/<a\s/i.test(html)) return html;
  const fragment = parseFragment(html, { sourceCodeLocationInfo: true });
  const edits = new Map<number, { end: number; attribute: string }>();
  const pending: DefaultTreeAdapterMap["childNode"][] = [...fragment.childNodes];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node == null || !("tagName" in node)) continue;
    pending.push(...node.childNodes);
    if (node.tagName !== "a") continue;
    const href = node.attrs.find(attr => attr.name === "href")?.value;
    const location = node.sourceCodeLocation?.attrs?.["href"];
    if (location == null || href == null || href.trim() === "" || href.trim().startsWith("#")) continue;
    const url = emailLink(href, frontEnd, campaign);
    if (url !== href) {
      edits.set(location.startOffset, { end: location.endOffset, attribute: 'href="' + escape(url) + '"' });
    }
  }
  for (const [start, { end, attribute }] of [...edits].sort(([a], [b]) => b - a)) {
    html = html.slice(0, start) + attribute + html.slice(end);
  }
  return html;
}

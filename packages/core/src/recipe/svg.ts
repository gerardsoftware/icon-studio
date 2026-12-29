import { Effect } from 'effect';

import { doubleStrokeWidth } from './shapes.ts';
import { colorAlpha, interpolateColor } from './color.ts';
import { AssetError } from '#errors';
import type { ValidationIssue } from '#errors';
import type { AppearanceMode, BackgroundSpec, FillSpec, ImageLayerSpec, LayerSpec, TargetName } from './schema.ts';
import type { ImageSize } from './image-size.ts';
import type { ResolvedRecipe } from './resolve.ts';
import { selectTargetDesign } from './variants.ts';
import { gradientLine, verticalGradient } from '../renderer/gradient.ts';
import type { LinearGradient } from '../renderer/gradient.ts';
import { LayerShadow, Material, resolveGlass } from '../renderer/glass-contract.ts';
import type { GlassState } from '../renderer/glass-contract.ts';
import { getImageBox, planTarget, sharedGlassGroups } from './target.ts';
import type { ImageBox } from './target.ts';

/** The Liquid Composer canvas edge in points. Layouts are percentages of it. */
export const CanvasSize = 1024;

export interface ViewBox {
  readonly minX: number;
  readonly minY: number;
  readonly width: number;
  readonly height: number;
}

/** An SVG that passed the safety and portability checks, split into the parts needed to compose it. */
export interface ValidatedSvg {
  readonly assetPath: string;
  /** The original document. */
  readonly content: string;
  readonly viewBox: ViewBox;
  /** The size Liquid Composer reads: `width`/`height` attributes when both parse, otherwise the viewBox. */
  readonly naturalSize: { readonly width: number; readonly height: number };
  /** Attributes of the root `<svg>`, in document order. */
  readonly rootAttributes: ReadonlyArray<readonly [name: string, value: string]>;
  /** Markup between the root start and end tags. */
  readonly inner: string;
  readonly warnings: ReadonlyArray<string>;
}

/** Artwork prepared for paint. Padding is relative to the original width and height on each side. */
export interface VectorArtwork {
  readonly svg: ValidatedSvg;
  readonly padding: number;
}

/** Ensures the parsed `<svg>` root carries an exact `xmlns` attribute so standalone image decoding works in browsers. */
export function ensureSvgNamespace(svg: string): string {
  const xml = parseXmlDocument(svg);
  if (typeof xml === 'string' || xml.rootName.toLowerCase() !== 'svg') {
    return svg;
  }
  if (xml.rootAttributes.some(([name]) => name === 'xmlns')) {
    return svg;
  }
  const insertAt = xml.rootTagStart + 1 + xml.rootName.length;
  return `${svg.slice(0, insertAt)} xmlns="http://www.w3.org/2000/svg"${svg.slice(insertAt)}`;
}

/**
 * Ensures the `<svg>` root carries `xmlns`, `width`, and `height` attributes (derived from `viewBox` when missing)
 * so browser `<img>` elements decode with non-zero intrinsic dimensions for Canvas 2D `drawImage`.
 */
export function ensureSvgDimensions(svg: string): string {
  const withNs = ensureSvgNamespace(svg);
  const xml = parseXmlDocument(withNs);
  if (typeof xml === 'string' || xml.rootName.toLowerCase() !== 'svg') {
    return withNs;
  }
  const hasWidth = xml.rootAttributes.some(([name]) => name === 'width');
  const hasHeight = xml.rootAttributes.some(([name]) => name === 'height');
  if (hasWidth && hasHeight) {
    return withNs;
  }
  const viewBoxValue = xml.rootAttributes.find(([name]) => name === 'viewBox')?.[1];
  const viewBox = (viewBoxValue === undefined ? undefined : parseViewBox(viewBoxValue)) ?? EmptyViewBox;
  const width = viewBox.width > 0 ? viewBox.width : CanvasSize;
  const height = viewBox.height > 0 ? viewBox.height : CanvasSize;
  const attrs = `${hasWidth ? '' : ` width="${width}"`}${hasHeight ? '' : ` height="${height}"`}`;
  const insertAt = xml.rootTagStart + 1 + xml.rootName.length;
  return `${withNs.slice(0, insertAt)}${attrs}${withNs.slice(insertAt)}`;
}

/**
 * Checks that an SVG is static, self-contained artwork that renders identically everywhere: no scripts,
 * no external resources, no `<foreignObject>`, and no live text.
 */
export const validateSvg = Effect.fnUntraced(function* (
  content: string,
  assetPath: string,
): Effect.fn.Return<ValidatedSvg, AssetError> {
  const result = inspectSvg(content, assetPath);
  if (result instanceof AssetError) {
    return yield* result;
  }
  return result;
});

/** Element extraction validates the entire source, even when only a small subtree is requested. */
export function readSvgElements(content: string): ReadonlyArray<XmlElement> | string {
  const elements: Array<XmlElement> = [];
  const result = inspectSvg(content, 'SVG', elements);
  return result instanceof AssetError ? result.message : elements;
}

const SvgNamespace = 'http://www.w3.org/2000/svg';
const DescriptiveElements = new Set(['metadata', 'title', 'desc']);

/** Keep validation on the full document, but exclude descriptive subtrees from drawing and style lookup. */
export function readDrawingElements(content: string) {
  const elements = readSvgElements(content);
  if (typeof elements === 'string') {
    return elements;
  }
  let skipUntil = 0;
  const drawing = elements.filter((element) => {
    if (element.start < skipUntil) {
      return false;
    }
    if (DescriptiveElements.has(svgLocalName(element)) || !inSvgNamespace(element)) {
      skipUntil = element.end;
      return false;
    }
    return true;
  });
  return drawing.length ? drawing : 'Expected an SVG root in the SVG namespace';
}

export function svgLocalName(element: XmlElement) {
  return element.name.slice(element.name.indexOf(':') + 1);
}

function inSvgNamespace(element: XmlElement) {
  const colon = element.name.indexOf(':');
  const declaration = colon < 0 ? 'xmlns' : 'xmlns:' + element.name.slice(0, colon);
  for (let node: XmlElement | undefined = element; node; node = node.parent) {
    const namespace = node.attributes.find(([key]) => key === declaration);
    if (namespace) {
      return namespace[1] === SvgNamespace;
    }
    // An unprefixed parent has already passed the default namespace check.
    if (colon < 0 && !node.parent?.name.includes(':')) {
      return true;
    }
  }
  return false;
}

function inspectSvg(content: string, assetPath: string, elements?: Array<XmlElement>): ValidatedSvg | AssetError {
  const fail = (issues: ReadonlyArray<ValidationIssue>) =>
    new AssetError({
      message: `${assetPath}: ${issues.map((issue) => issue.message).join('; ')}`,
      assetPath,
      issues,
    });

  const xml = parseXmlDocument(content, undefined, elements);
  if (typeof xml === 'string') {
    const isNotSvg = !/<svg\b/i.test(content);
    const safety = findSafetyIssues(content, assetPath);
    return fail([
      {
        path: assetPath,
        message: isNotSvg ? 'Expected an <svg> root element' : xml,
        code: isNotSvg ? 'svg_not_svg' : 'svg_malformed',
      },
      ...safety,
    ]);
  }
  if (xml.rootName.toLowerCase() !== 'svg') {
    return fail([
      { path: assetPath, message: 'Expected an <svg> root element', code: 'svg_not_svg' },
      ...findSafetyIssues(content, assetPath),
    ]);
  }

  const rootAttributes = xml.rootAttributes;
  const viewBoxValue = rootAttributes.find(([name]) => name === 'viewBox')?.[1];
  const viewBox = viewBoxValue === undefined ? undefined : parseViewBox(viewBoxValue);
  const viewBoxIssue: ReadonlyArray<ValidationIssue> = (() => {
    if (viewBoxValue === undefined) {
      return [
        {
          path: assetPath,
          message: 'Missing viewBox; add viewBox="0 0 1024 1024" (or the artwork bounds) to the <svg> root',
          code: 'svg_viewbox',
        },
      ];
    }
    if (!viewBox) {
      return [
        {
          path: assetPath,
          message: `Invalid viewBox "${viewBoxValue}"; expected "minX minY width height" with a positive width and height`,
          code: 'svg_viewbox',
        },
      ];
    }
    return [];
  })();

  const issues = [...viewBoxIssue, ...findSafetyIssues(content, assetPath)];
  if (issues.length > 0 || !viewBox) {
    return fail(issues);
  }

  return {
    assetPath,
    content,
    viewBox,
    naturalSize: getNaturalSize(rootAttributes, viewBox),
    rootAttributes,
    inner: xml.inner,
    warnings: [],
  };
}

/**
 * The natural size of SVG markup in CSS pixels: its root `width` and `height`, or else its viewBox. Zero when
 * the markup is not well-formed or declares neither.
 */
export function readSvgSize(content: string): ImageSize {
  const xml = parseXmlDocument(content);
  if (typeof xml === 'string') {
    return { width: 0, height: 0 };
  }
  const viewBoxValue = xml.rootAttributes.find(([name]) => name === 'viewBox')?.[1];
  const viewBox = (viewBoxValue === undefined ? undefined : parseViewBox(viewBoxValue)) ?? EmptyViewBox;
  return getNaturalSize(xml.rootAttributes, viewBox);
}

const EmptyViewBox: ViewBox = { minX: 0, minY: 0, width: 0, height: 0 };

const AttributePattern = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
const ExternalUrl = /^\s*(?:https?:|\/\/|file:)/i;
const PredefinedXmlEntities = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

function parseAttributes(source: string): ReadonlyArray<readonly [string, string]> {
  return [...source.matchAll(AttributePattern)].map((match) => [
    match[1] ?? '',
    match[2] ?? match[3] ?? match[4] ?? '',
  ]);
}

function parseViewBox(value: string): ViewBox | undefined {
  const parts = value
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) {
    return undefined;
  }
  const [minX = 0, minY = 0, width = 0, height = 0] = parts;
  return width > 0 && height > 0 ? { minX, minY, width, height } : undefined;
}

// Liquid Composer converts these units to points when it reads an SVG's natural size.
const UnitsInPoints = new Map([
  ['', 1],
  ['px', 1],
  ['pt', 1],
  ['pc', 12],
  ['in', 72],
  ['cm', 72 / 2.54],
  ['mm', 72 / 25.4],
]);

function getNaturalSize(attributes: ReadonlyArray<readonly [string, string]>, viewBox: ViewBox) {
  const read = (name: string) => {
    const value = attributes.find(([key]) => key === name)?.[1] ?? '';
    const match = /^\s*([\d.]+)\s*(px|pt|pc|in|cm|mm)?\s*$/i.exec(value);
    return match ? Number(match[1]) * (UnitsInPoints.get((match[2] ?? '').toLowerCase()) ?? 1) : 0;
  };
  const width = read('width');
  const height = read('height');
  return width > 0 && height > 0 ? { width, height } : { width: viewBox.width, height: viewBox.height };
}

interface ParsedXmlDocument {
  readonly rootName: string;
  readonly rootAttributes: ReadonlyArray<readonly [string, string]>;
  readonly rootTagStart: number;
  readonly inner: string;
}

type AttributeVisitor = (tag: string, attribute: string, value: string, start: number, tagStart: number) => void;

/** Editable presentation attributes and inline declarations with offsets in the original XML. */
export function listSvgStyles(content: string) {
  const fields: Array<{
    property: 'fill' | 'stroke' | 'stop-color' | 'stroke-width';
    element: string;
    value: string;
    start: number;
    implicit?: boolean;
    renderedWidth?: { start: number; value: string };
  }> = [];
  let hasFill = false;
  let hasWidth = false;
  let stencil = -1;
  let aligned: { tagStart: number; start: number; value: string } | undefined;
  function collect(element: string, property: string, raw: string, start: number, tagStart?: number) {
    if (property !== 'fill' && property !== 'stroke' && property !== 'stop-color' && property !== 'stroke-width') {
      return;
    }
    if (property === 'fill') {
      hasFill = true;
    }
    if (property === 'stroke-width') {
      hasWidth = true;
    }
    const value = raw.trim();
    if (value && !/^(?:none|inherit|transparent|url\(|var\()/i.test(value)) {
      const offset = start + raw.indexOf(value);
      if (
        property === 'stroke-width' &&
        aligned &&
        tagStart === aligned.tagStart &&
        doubleStrokeWidth(aligned.value) === value
      ) {
        fields.push({
          element,
          property,
          value: aligned.value,
          start: aligned.start,
          renderedWidth: { start: offset, value },
        });
      } else {
        fields.push({ element, property, value, start: offset });
      }
    }
  }
  const xml = parseXmlDocument(content, (element, attribute, value, start, tagStart) => {
    // Generated stencils have no editable paint. Aligned outlines expose the logical width to
    // the same style index as their centered counterparts, including in grouped SVG assets.
    if (attribute === 'data-icon-studio' && value === 'stencil') {
      stencil = tagStart;
    } else if (attribute === 'data-icon-studio-width') {
      aligned = { tagStart, value, start };
    }
    if (tagStart === stencil) {
      return;
    }
    if (attribute !== 'style') {
      collect(element, attribute, value, start, tagStart);
      return;
    }
    for (const match of value.matchAll(/(?:^|[;{])\s*(fill|stroke|stop-color|stroke-width)\s*:\s*([^;!}]+)/gi)) {
      const [, property, raw] = match;
      if (property && raw) {
        collect(element, property.toLowerCase(), raw, start + match.index + match[0].length - raw.length);
      }
    }
  });
  if (typeof xml === 'string' || xml.rootName !== 'svg') {
    return [];
  }
  // Put an inherited default first so that writing it onto the root keeps subsequent indexes stable.
  const start = xml.rootTagStart + 4;
  if (fields.some((field) => field.property === 'stroke') && !hasWidth) {
    fields.unshift({ property: 'stroke-width', element: 'svg', value: '1', start, implicit: true });
  } else if (!hasFill && !fields.some((field) => field.property === 'stroke')) {
    fields.unshift({ property: 'fill', element: 'svg', value: '#000000', start, implicit: true });
  }
  return fields;
}

/** Apply one indexed style to its original SVG. Apply multiple edits in reverse source order. */
export function replaceSvgStyle(svg: string, field: ReturnType<typeof listSvgStyles>[number], value: string) {
  const { start, renderedWidth } = field;
  if (field.implicit) {
    return svg.slice(0, start) + ` ${field.property}="${value}"` + svg.slice(start);
  }
  if (renderedWidth) {
    svg =
      svg.slice(0, renderedWidth.start) +
      doubleStrokeWidth(value) +
      svg.slice(renderedWidth.start + renderedWidth.value.length);
  }
  return svg.slice(0, start) + value + svg.slice(start + field.value.length);
}

export interface XmlElement {
  readonly name: string;
  readonly attributes: ReadonlyArray<readonly [string, string]>;
  readonly start: number;
  readonly openEnd: number;
  readonly parent: XmlElement | undefined;
  end: number;
}

/** Strict XML well-formedness parser that also extracts exact root boundaries and attributes. */
function parseXmlDocument(
  content: string,
  visit?: AttributeVisitor,
  elements?: Array<XmlElement>,
): ParsedXmlDocument | string {
  const stack: Array<string> = [];
  let parent: XmlElement | undefined;
  let rootName: string | undefined;
  let rootAttributes: ReadonlyArray<readonly [string, string]> = [];
  let rootTagStart = 0;
  let rootInnerStart = 0;
  let rootInnerEnd = 0;
  let index = 0;

  while (index < content.length) {
    const found = content.indexOf('<', index);
    const next = found === -1 ? content.length : found;
    const text = content.slice(index, next);
    if (stack.length === 0 && text.trim() !== '') {
      return 'Unexpected text outside the root element';
    }
    if (stack.at(-1) === 'style') {
      visit?.('style', 'style', text, index, index);
    }
    const entityError = stack.length > 0 ? findEntityError(text) : undefined;
    if (entityError !== undefined) {
      return entityError;
    }
    if (found === -1) {
      break;
    }
    if (content.startsWith('<!--', next)) {
      const end = content.indexOf('-->', next + 4);
      if (end === -1) {
        return 'Unterminated XML comment';
      }
      index = end + 3;
      continue;
    }
    if (content.startsWith('<![CDATA[', next)) {
      if (stack.length === 0) {
        return 'Unexpected CDATA section outside the root element';
      }
      const end = content.indexOf(']]>', next + 9);
      if (end === -1) {
        return 'Unterminated CDATA section';
      }
      index = end + 3;
      continue;
    }
    if (content.startsWith('<?', next)) {
      const end = content.indexOf('?>', next + 2);
      if (end === -1) {
        return 'Unterminated XML processing instruction';
      }
      index = end + 2;
      continue;
    }
    if (content.startsWith('<!DOCTYPE', next) || content.startsWith('<!doctype', next)) {
      const end = skipDoctype(content, next);
      if (end === -1) {
        return 'Unterminated DOCTYPE declaration';
      }
      index = end;
      continue;
    }
    if (content.startsWith('</', next)) {
      const close = /^<\/([A-Za-z_][\w:.-]*)\s*>/.exec(content.slice(next));
      if (!close) {
        return 'Malformed closing XML tag';
      }
      const closingName = close[1] ?? '';
      const expected = stack.pop();
      if (expected === undefined) {
        return `Unexpected closing </${closingName}> tag`;
      }
      if (expected !== closingName) {
        return `Mismatched closing tag </${closingName}>; expected </${expected}>`;
      }
      if (stack.length === 0) {
        rootInnerEnd = next;
      }
      index = next + close[0].length;
      if (parent) {
        parent.end = index;
        parent = parent.parent;
      }
      continue;
    }
    const parsed = parseXmlStartTag(content, next, visit);
    if (typeof parsed === 'string') {
      return parsed;
    }
    if (stack.length === 0) {
      if (rootName !== undefined) {
        return `Unexpected second root element <${parsed.name}>`;
      }
      rootName = parsed.name;
      rootAttributes = parsed.attributes;
      rootTagStart = next;
      rootInnerStart = parsed.end;
      rootInnerEnd = parsed.end;
    }
    if (elements) {
      const element: XmlElement = {
        name: parsed.name,
        attributes: parsed.attributes,
        start: next,
        openEnd: parsed.end,
        end: parsed.end,
        parent,
      };
      elements.push(element);
      if (!parsed.selfClosing) {
        parent = element;
      }
    }
    if (!parsed.selfClosing) {
      stack.push(parsed.name);
    }
    index = parsed.end;
  }

  if (stack.length > 0) {
    return `Unclosed <${stack.at(-1)}> element`;
  }
  if (rootName === undefined) {
    return 'Expected an <svg> root element';
  }
  return {
    rootName,
    rootAttributes,
    rootTagStart,
    inner: content.slice(rootInnerStart, rootInnerEnd),
  };
}

function findEntityError(text: string): string | undefined {
  let index = text.indexOf('&');
  while (index !== -1) {
    const match = /^&(?:#(\d+)|#x([0-9a-fA-F]+)|([A-Za-z_][\w:.-]*));/.exec(text.slice(index));
    if (!match) {
      return 'Unescaped "&" or malformed XML entity reference';
    }
    const decimal = match[1];
    const hex = match[2];
    const named = match[3];
    if (decimal !== undefined || hex !== undefined) {
      const codePoint = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex ?? '', 16);
      if (!isValidXmlCodePoint(codePoint)) {
        return `Invalid XML character reference "${match[0]}"`;
      }
    }
    if (named !== undefined && !PredefinedXmlEntities.has(named)) {
      return `Undefined XML entity "&${named};"`;
    }
    index = text.indexOf('&', index + match[0].length);
  }
  return undefined;
}

/** XML 1.0 Char production: rejects NUL, other disallowed C0 controls, UTF-16 surrogates, and out-of-range values. */
function isValidXmlCodePoint(codePoint: number): boolean {
  return (
    codePoint === 0x09 ||
    codePoint === 0x0a ||
    codePoint === 0x0d ||
    (codePoint >= 0x20 && codePoint <= 0xd7_ff) ||
    (codePoint >= 0xe0_00 && codePoint <= 0xff_fd) ||
    (codePoint >= 0x1_00_00 && codePoint <= 0x10_ff_ff)
  );
}

function skipDoctype(content: string, start: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (let index = start; index < content.length; index++) {
    const ch = content[index];
    if (quote !== undefined) {
      if (ch === quote) {
        quote = undefined;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth = Math.max(0, depth - 1);
    } else if (ch === '>' && depth === 0) {
      return index + 1;
    }
  }
  return -1;
}

function parseXmlStartTag(
  content: string,
  start: number,
  visit?: AttributeVisitor,
):
  | {
      readonly name: string;
      readonly attributes: ReadonlyArray<readonly [string, string]>;
      readonly selfClosing: boolean;
      readonly end: number;
    }
  | string {
  const nameMatch = /^<([A-Za-z_][\w:.-]*)/.exec(content.slice(start));
  if (!nameMatch) {
    return 'Malformed XML start tag';
  }
  const name = nameMatch[1] ?? '';
  let index = start + nameMatch[0].length;
  const seenAttributes = new Set<string>();
  const attributes: Array<readonly [string, string]> = [];

  while (index < content.length) {
    const wsStart = index;
    while (index < content.length && /\s/.test(content[index] ?? '')) {
      index++;
    }
    if (content.startsWith('/>', index)) {
      return { name, attributes, selfClosing: true, end: index + 2 };
    }
    if (content[index] === '>') {
      return { name, attributes, selfClosing: false, end: index + 1 };
    }
    // XML requires whitespace before every attribute name.
    if (index === wsStart) {
      return `Missing whitespace before attribute in <${name}>`;
    }
    const attrMatch = /^([A-Za-z_][\w:.-]*)\s*=\s*(["'])/.exec(content.slice(index));
    if (!attrMatch) {
      return `Malformed attribute in <${name}>`;
    }
    const attrName = attrMatch[1] ?? '';
    if (seenAttributes.has(attrName)) {
      return `Duplicate attribute "${attrName}" in <${name}>`;
    }
    seenAttributes.add(attrName);
    const quote = attrMatch[2] ?? '"';
    const valueStart = index + attrMatch[0].length;
    const valueEnd = content.indexOf(quote, valueStart);
    if (valueEnd === -1) {
      return `Unterminated attribute value for "${attrName}" in <${name}>`;
    }
    const value = content.slice(valueStart, valueEnd);
    if (value.includes('<')) {
      return `Unescaped "<" in attribute "${attrName}" of <${name}>`;
    }
    const entityError = findEntityError(value);
    if (entityError !== undefined) {
      return `${entityError} in attribute "${attrName}" of <${name}>`;
    }
    visit?.(name, attrName, value, valueStart, start);
    attributes.push([attrName, value]);
    index = valueEnd + 1;
  }
  return `Unclosed <${name}> start tag`;
}

function findSafetyIssues(content: string, path: string): Array<ValidationIssue> {
  const issues: Array<ValidationIssue> = [];
  const add = (code: string, message: string) => issues.push({ path, message, code });
  const tags = content.match(/<[a-zA-Z][^>]*>/g) ?? [];

  if (/<!ENTITY/i.test(content)) {
    add('svg_entity', 'DOCTYPE entity declarations are not allowed; remove the DOCTYPE');
  }
  if (/<script\b/i.test(content)) {
    add('svg_script', '<script> elements are not allowed; icons must be static artwork');
  }
  const handler = tags.flatMap((tag) => /\s(on[a-z]+)\s*=/i.exec(tag)?.[1] ?? [])[0];
  if (handler !== undefined) {
    add('svg_event_handler', `Event handler attributes such as ${handler}="…" are not allowed; remove them`);
  }
  if (/(?:java|vb)script\s*:/i.test(content)) {
    add('svg_script_uri', 'javascript: and vbscript: URIs are not allowed');
  }
  if (/<foreignObject\b/i.test(content)) {
    add('svg_foreign_object', '<foreignObject> is not allowed; replace embedded HTML with SVG shapes');
  }
  if (/<(?:text|tspan|textPath)\b/i.test(content)) {
    add(
      'svg_text',
      '<text>, <tspan> and <textPath> are not allowed because fonts differ between renderers; convert text to outlined paths (e.g. "Create Outlines" or "Object to Path")',
    );
  }

  const references = tags.flatMap((tag) =>
    parseAttributes(tag.replace(/^<[^\s>]+/, ''))
      .filter(([name]) => name === 'href' || name === 'xlink:href' || name === 'src')
      .map(([, value]) => value),
  );
  const externalReference = references.find((value) => ExternalUrl.test(value));
  if (externalReference !== undefined) {
    add('svg_external_resource', `External resource "${externalReference}" is not allowed; embed it as a data: URL`);
  }
  const relativeReference = references.find(
    (value) => !ExternalUrl.test(value) && !/^\s*(?:#|data:)/i.test(value) && !/^\s*(?:java|vb)script:/i.test(value),
  );
  if (relativeReference !== undefined) {
    add(
      'svg_external_resource',
      `Reference to the file "${relativeReference}" cannot be resolved once the SVG is embedded; inline it as a data: URL`,
    );
  }
  const cssUrl = [...content.matchAll(/url\(\s*['"]?([^'")]*)/gi)]
    .map((match) => match[1] ?? '')
    .find((value) => !/^\s*(?:#|data:)/i.test(value));
  if (cssUrl !== undefined) {
    add('svg_external_resource', `CSS url(${cssUrl}) is not allowed; only url(#id) and data: URLs are self-contained`);
  }
  if (/@import\b/i.test(content)) {
    add('svg_external_resource', 'CSS @import is not allowed; inline the styles');
  }
  return issues;
}

// ── Background ──

// Liquid Composer 2.1.0 paints the Dark appearance on this fixed plate, whatever the recipe background.
const DarkPlate = ['#1F1F1F', '#0F0F0F'] as const;
// The Clear appearances start from a black plate, which Liquid Composer's clear encoder turns into #00ff00.
const ClearPlate = '#000000';
// Liquid Composer's background when a recipe has none.
const DefaultBackgroundColor = '#00c3d0';

/**
 * Builds a full-bleed SVG of the background plate Liquid Composer paints for `appearance`, using its
 * hue/tint/brightness formula, custom gradient, Dark plate, or Clear plate.
 */
export function synthesizeBackgroundSvg(
  background: BackgroundSpec | undefined,
  appearance: AppearanceMode,
  size: number = CanvasSize,
): string {
  const open = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`;
  if (appearance === 'clear' || appearance === 'clearDark') {
    return `${open}<rect width="${size}" height="${size}" fill="${ClearPlate}"/></svg>`;
  }
  const gradient = appearance === 'dark' ? verticalGradient(DarkPlate) : getBackgroundGradient(background);
  return [
    open,
    `<defs>${gradientMarkup('background', gradient, size, fullBleed)}</defs>`,
    `<rect width="${size}" height="${size}" fill="url(#background)"/>`,
    '</svg>',
  ].join('');
}

/** The top and bottom colors of the plate `synthesizeBackgroundSvg` paints for `appearance`. */
export function getPlateColors(
  background: BackgroundSpec | undefined,
  appearance: AppearanceMode,
): readonly [string, string] {
  if (appearance === 'clear' || appearance === 'clearDark') {
    return [ClearPlate, ClearPlate];
  }
  return appearance === 'dark' ? DarkPlate : getBackgroundColors(background);
}

export function getBackgroundGradient(background: BackgroundSpec | undefined): LinearGradient {
  return background && 'stops' in background ? background : verticalGradient(getBackgroundColors(background));
}

/** The endpoint colors. Use getBackgroundGradient when drawing the entire plate. */
export function getBackgroundColors(background: BackgroundSpec | undefined): readonly [string, string] {
  if (!background) {
    return getDefaultGradient(DefaultBackgroundColor);
  }
  if ('colors' in background) {
    return background.colors;
  }
  if ('stops' in background) {
    const stops = background.stops.toSorted((a, b) => a.offset - b.offset);
    return [stops[0]?.color ?? DefaultBackgroundColor, stops.at(-1)?.color ?? DefaultBackgroundColor];
  }
  return getHueTintColors(background.hue, background.tint ?? 20, background.brightness ?? 100);
}

/** Liquid Composer's `bgColorsFromHueTint`: top and bottom colors of a preset background. */
function getHueTintColors(hue: number, tint: number, brightness: number): readonly [string, string] {
  const gain = Math.max(0.05, brightness / 100);
  const tintRatio = tint / 100;
  const topSaturation = Math.max(0, Math.round(85 * (1 - tintRatio)));
  const bottomSaturation = Math.max(0, Math.round(68 * (1 - tintRatio)));
  const topLightness = Math.min(100, Math.round((48 + tint * 0.52) * gain));
  const bottomLightness = Math.min(100, Math.round((61 + tint * 0.39) * gain));
  return [`hsl(${hue}, ${topSaturation}%, ${topLightness}%)`, `hsl(${hue}, ${bottomSaturation}%, ${bottomLightness}%)`];
}

/** Liquid Composer's default two-stop gradient derived from one base color. */
function getDefaultGradient(color: string): readonly [string, string] {
  const channels = [1, 3, 5].map((offset) => Number.parseInt(color.slice(offset, offset + 2), 16) / 255);
  const [red = 0, green = 0, blue = 0] = channels;
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  const shift = (() => {
    if (luminance <= 0.25) {
      return 0.04;
    }
    if (luminance <= 0.5) {
      return 0.08;
    }
    if (luminance <= 0.75) {
      return 0.15;
    }
    return -0.05;
  })();
  const shifted = `#${channels
    .map((channel) => {
      const contrasted = channel + 0.2 * (channel - luminance);
      const value = contrasted + shift * (shift < 0 ? contrasted : 1 - contrasted);
      return Math.round(Math.min(1, Math.max(0, value)) * 255)
        .toString(16)
        .padStart(2, '0');
    })
    .join('')}`;
  return shift > 0 ? [shifted, color] : [color, shifted];
}

// ── Composition ──

export interface ComposedSvg {
  readonly svg: string;
  readonly warnings: ReadonlyArray<string>;
  /** A raster foreground was omitted from the vector rendition. */
  readonly omittedRaster?: boolean;
  readonly glass?: boolean;
}

/**
 * Builds the favicon SVG. Uses `assets.favicon` verbatim when set; otherwise composes the background plate
 * and the SVG layers, bottom to top, as vector markup. SVG masks and filters approximate glass on vector layers.
 */
export function composeVectorFavicon(
  recipe: ResolvedRecipe,
  size = CanvasSize,
  appearance?: AppearanceMode,
): ComposedSvg {
  const resolved = selectTargetDesign(recipe, 'web');
  if (resolved.assets.favicon) {
    return { svg: resolved.assets.favicon.content, warnings: [] };
  }

  const plan = planTarget(resolved, 'web', {
    appearance: appearance ?? (resolved.dark || resolved.config.androidThemed !== undefined ? 'default' : undefined),
  });
  const document = new SvgDocument();
  const plateMarkup = (() => {
    if (plan.enclosure === 'transparent' || plan.plate.kind === 'none') {
      return '';
    }
    if (plan.plate.kind === 'svg') {
      return document.place(plan.plate.svg, 'bg', fullBleed);
    }
    const synthesized = synthesizeBackgroundSvg(plan.background, plan.appearance);
    return Effect.runSync(
      validateSvg(synthesized, 'background').pipe(Effect.map((svg) => document.place(svg, 'bg', fullBleed))),
    );
  })();

  const warnings = [...plan.warnings];
  const images = listPlannedImageLayers(plan.layers).filter(({ layer }) => layer.visible !== false);
  const needsBackdrop = images.some(
    ({ layer: { liquidGlass: glass } }) =>
      glass?.enabled !== false && (glass?.refraction?.enabled || glass?.blur?.enabled),
  );
  const layerMarkup = renderLayers(plan.layers, resolved, document, warnings, {
    needsBackdrop,
    plate: Boolean(plateMarkup),
    groups: sharedGlassGroups(resolved, plan),
  });
  const omittedRaster = images.some(({ path }) => resolved.layerAssets[path]?.kind === 'raster');
  const plate = needsBackdrop && plateMarkup ? `<g id="ic_background">${plateMarkup}</g>` : plateMarkup;
  let body = plate + layerMarkup;
  if (plan.enclosure === 'circle') {
    const r = CanvasSize / 2;
    document.defs.push(`<clipPath id="ic_enclosure"><circle cx="${r}" cy="${r}" r="${r}"/></clipPath>`);
    body = `<g clip-path="url(#ic_enclosure)">${body}</g>`;
  } else if (plan.enclosure === 'squircle') {
    document.defs.push(
      `<clipPath id="ic_enclosure"><path id="ic_plate" d="${getSquirclePath(CanvasSize)}"/></clipPath>`,
    );
    if (document.glass && plateMarkup) {
      // Soften the plate's rim independently of any artwork that reaches the edge.
      document.defs.push(
        '<linearGradient id="ic_rim" x1="0" y1="0" x2="0" y2="1"><stop stop-color="white" stop-opacity=".42"/><stop offset=".5" stop-color="white" stop-opacity="0"/><stop offset="1" stop-color="white" stop-opacity=".24"/></linearGradient>',
        `<filter id="ic_soften" filterUnits="userSpaceOnUse" ${CanvasRegion}><feGaussianBlur stdDeviation="9"/></filter>`,
      );
      body +=
        '<use xlink:href="#ic_plate" fill="none" stroke="url(#ic_rim)" stroke-width="18" filter="url(#ic_soften)"/>';
    }
    body = `<g clip-path="url(#ic_enclosure)">${body}</g>`;
  }
  return { svg: document.serialize(body, CanvasSize, size), warnings, omittedRaster, glass: document.glass };
}

export interface MonochromeSvg {
  /** The silhouette, or `null` when no single foreground can be chosen. */
  readonly svg: string | null;
  /** `asset` when `assets.monochrome` is used verbatim, `derived` when built from a planned layer, or `null`. */
  readonly source: 'asset' | 'derived' | null;
  readonly warnings: ReadonlyArray<string>;
}

export interface MonochromeOptions {
  /** Target whose visibility and layer overrides are applied. Defaults to `android`. */
  readonly target?: TargetName;
  /** Base scale for Android adaptive layers or fallback scale for other targets. */
  readonly defaultForegroundScale?: number;
}

/**
 * Builds a single-color `#FFFFFF` silhouette for monochrome and themed icons. Uses `assets.monochrome`
 * verbatim in asset mode. With monoLayers, unions all visible layers. Older recipes select one foreground.
 * Returns `null` when the foreground is ambiguous instead of inventing artwork.
 */
export function deriveMonochromeSvg(recipe: ResolvedRecipe, options: MonochromeOptions = {}): MonochromeSvg {
  const resolved = selectTargetDesign(recipe, options.target ?? 'android', 'monochrome');
  const mode = resolved.config.androidThemed;
  if (mode === 'off') {
    return { svg: null, source: null, warnings: [] };
  }
  if (mode !== 'logo' && resolved.assets.monochrome) {
    return { svg: resolved.assets.monochrome.content, source: 'asset', warnings: [] };
  }
  if (mode === 'asset') {
    return { svg: null, source: null, warnings: ['monochrome: upload an SVG silhouette in assets.monochrome'] };
  }

  const monoLayers = mode === 'logo' ? resolved.config.monoLayers : undefined;
  const plan = planTarget(resolved, options.target ?? 'android', {
    defaultForegroundScale: options.defaultForegroundScale,
    monoLayers,
  });
  if (monoLayers) {
    const visible = listPlannedImageLayers(plan.layers).filter(({ layer }) => layer.visible !== false);
    return composeSilhouette(resolved, visible);
  }
  const foregroundName = resolved.assets.foregroundLayer;
  // An explicitly chosen themed silhouette is independent of the full-color Android layer visibility.
  const candidates = listPlannedImageLayers(plan.layers).filter(
    ({ layer }) =>
      layer.visible !== false || (mode === 'logo' && foregroundName && layer.name?.trim() === foregroundName),
  );
  const chosen = foregroundName
    ? candidates.find(({ layer }) => layer.name?.trim() === foregroundName.trim())
    : candidates.length === 1
      ? candidates[0]
      : undefined;

  if (!chosen) {
    const reason = foregroundName
      ? `assets.foregroundLayer "${foregroundName}" is hidden`
      : candidates.length === 0
        ? 'the recipe has no visible image layer'
        : `the recipe has ${candidates.length} visible layers (${candidates.map(({ layer }) => layer.name ?? '(unnamed)').join(', ')})`;
    return {
      svg: null,
      source: null,
      warnings: [`monochrome: ${reason}; set assets.monochrome or assets.foregroundLayer to choose the silhouette`],
    };
  }

  const asset = resolved.layerAssets[chosen.path];
  if (asset?.kind !== 'svg' && (mode !== 'logo' || asset?.kind !== 'raster' || chosen.layer.src === undefined)) {
    const kind = asset ? 'a raster image' : 'not an image';
    return {
      svg: null,
      source: null,
      warnings: [
        `monochrome: layer "${chosen.layer.name ?? chosen.path}" is ${kind}; set assets.monochrome to an SVG silhouette`,
      ],
    };
  }

  return composeSilhouette(resolved, [chosen]);
}

// Paint source alpha in one pass. Layer opacity, blend modes, fills and glass are deliberately excluded.
function composeSilhouette(resolved: ResolvedRecipe, layers: ReadonlyArray<PlannedImageLayer>): MonochromeSvg {
  const document = new SvgDocument();
  const art = layers
    .toReversed()
    .map(({ path, layer }, index) => {
      const asset = resolved.layerAssets[path];
      const id = 'm' + index;
      if (!asset) {
        return renderSquircleLayer(layer, id, document);
      }
      const box = getImageBox(layer, asset);
      return asset.kind === 'svg'
        ? document.place(asset.svg, id, box, asset.vector)
        : `<g transform="${getLayoutTransform(box.scale, box.x, box.y, box.rotation)}"><image width="${CanvasSize}" height="${CanvasSize}" href="${escapeAttribute(layer.src ?? '')}"/></g>`;
    })
    .join('');
  if (!art) {
    return {
      svg: null,
      source: null,
      warnings: ['Monochrome: show at least one layer to generate a Material You icon for Android.'],
    };
  }
  document.defs.push(WhiteFilter);
  return { svg: document.serialize(`<g filter="url(#ic_white)">${art}</g>`), source: 'derived', warnings: [] };
}

interface PlannedImageLayer {
  readonly path: string;
  readonly layer: ImageLayerSpec;
}

function listPlannedImageLayers(layers: ReadonlyArray<LayerSpec>): ReadonlyArray<PlannedImageLayer> {
  return layers.flatMap((layer, index): ReadonlyArray<PlannedImageLayer> => {
    if (layer.type !== 'group') {
      return [{ path: `layers.${index}`, layer }];
    }
    if (layer.visible === false) {
      return [];
    }
    return (layer.layers ?? []).map((child, childIndex) => ({
      path: `layers.${index}.layers.${childIndex}`,
      layer: child,
    }));
  });
}

/** Compose the already-positioned shapes so a single glass pass sees their union. */
export function composeGlassSvg(layers: ReadonlyArray<ImageLayerSpec>, resolved: ResolvedRecipe, start: number) {
  const document = new SvgDocument();
  return document.serialize(renderLayers(layers, resolved, document, [], { start }));
}

/** Renders the planned layers bottom to top (the recipe lists them top to bottom). */
function renderLayers(
  layers: ReadonlyArray<LayerSpec>,
  resolved: ResolvedRecipe,
  document: SvgDocument,
  warnings: Array<string>,
  mode: { start: number } | { needsBackdrop: boolean; plate: boolean; groups: ReturnType<typeof sharedGlassGroups> },
) {
  // The renderer also uses this composer for its input. Only a standalone favicon needs SVG lighting.
  const favicon = 'groups' in mode;
  const start = favicon ? 0 : mode.start;
  const renderImage = (layer: ImageLayerSpec, path: string, glass = favicon) => {
    if (layer.visible === false) {
      return '';
    }
    const id = `l${document.nextIndex()}`;
    const label = layer.name ?? path;
    const asset = resolved.layerAssets[path];
    const body = (() => {
      if (!asset) {
        return renderSquircleLayer(layer, id, document);
      }
      if (asset.kind === 'raster') {
        warnings.push(`favicon: raster layer "${label}" was skipped; the favicon contains vector layers only`);
        return '';
      }
      const svg = asset.svg;
      if (/<style\b/i.test(svg.inner)) {
        warnings.push(`favicon: layer "${label}" uses <style>; its CSS selectors apply to the whole composed SVG`);
      }
      const box = getImageBox(layer, asset);
      return renderFilled(document.place(svg, id, box, asset.vector), layer.fill, id, document, box);
    })();
    if (!glass) {
      return wrapPresentation(body, layer);
    }
    const box = getImageBox(layer, asset);
    const size = asset?.kind === 'svg' ? asset.svg.naturalSize : undefined;
    // Wide SVGs are contained within a square and their fade follows the fitted height.
    const frame = size && size.width > size.height ? { ...box, scale: (box.scale * size.height) / size.width } : box;
    return paint(body, layer, frame, id);
  };

  // Build the sampled scene from references to the painted faces, excluding the
  // lens passes themselves. Stacked glass must never recursively re-render every lens below it.
  let backdrop = favicon && mode.plate ? '<use xlink:href="#ic_background"/>' : '';
  function paint(body: string, layer: ImageLayerSpec, frame: ImageBox, id: string, grouped = false) {
    if (!body) {
      return '';
    }
    const present = (art: string) => (grouped ? art : wrapPresentation(art, layer));
    const glass = resolveGlass(layer.liquidGlass);
    const lens = glass.enabled ? backdropFilter(id, glass, backdrop, document) : '';
    let face = lens ? `<g id="${id}_shape">${body}</g>` : body;
    if (glass.enabled && glass.translucency.enabled && glass.translucency.value > 0) {
      document.defs.push(fadeMask(id, frame, glass.translucency.value / 100));
      face = `<g mask="url(#${id}_maskGlass)">${face}</g>`;
      document.glass = true;
    }
    if (favicon && mode.needsBackdrop) {
      face = `<g id="${id}_face">${face}</g>`;
      backdrop += present(`<use xlink:href="#${id}_face"/>`);
    }
    const light = glass.enabled && glassFilter(id, glass);
    if (!light) {
      return present(lens + face);
    }
    document.defs.push(light);
    document.glass = true;
    return present(`<g filter="url(#${id}_glass)">${lens}${face}</g>`);
  }

  const folders: ReturnType<typeof sharedGlassGroups> = new Map();
  if (favicon) {
    for (const [index, folder] of mode.groups) {
      folders.set(index + folder.members.length - 1, folder);
    }
  }
  let result = '';
  for (let index = layers.length - 1; index >= 0; index--) {
    const layer = layers[index];
    const folder = folders.get(index);
    if (folder) {
      index -= folder.members.length - 1;
      const shapes = folder.members
        .map((member, i) => renderImage(member, 'layers.' + (index + i), false))
        .toReversed()
        .join('');
      const frame = folder.sameLayout ? getImageBox(folder.first, undefined) : fullBleed;
      result += paint(shapes, folder.first, frame, 'g' + index, true);
      continue;
    }
    if (!layer || layer.visible === false) {
      continue;
    }
    if (layer.type !== 'group') {
      result += renderImage(layer, `layers.${start + index}`);
      continue;
    }
    const previous = backdrop;
    let children = '';
    for (const [childIndex, child] of [...(layer.layers ?? []).entries()].reverse()) {
      children += renderImage(child, `layers.${index}.layers.${childIndex}`);
    }
    backdrop = previous + wrapPresentation(backdrop.slice(previous.length), layer);
    result += wrapPresentation(children, layer);
  }
  return result;
}

/** A layer without `src` is a full squircle painted with its fill, at its layout. */
function renderSquircleLayer(layer: ImageLayerSpec, id: string, document: SvgDocument) {
  const fill = layer.fill;
  if (!fill || fill.type === 'none') {
    return '';
  }
  const transform = getLayoutTransform(
    layer.layout?.scale ?? DefaultSvgScale,
    layer.layout?.x ?? 0,
    layer.layout?.y ?? 0,
    layer.layout?.rotation,
  );
  const paint = fill.type === 'solid' ? fill.color : '#fff';
  const path = `<path transform="${transform}" d="${getSquirclePath(CanvasSize)}" fill="${paint.slice(0, 7)}"${colorAlpha(paint) < 1 ? ` fill-opacity="${colorAlpha(paint)}"` : ''}/>`;
  return fill.type === 'solid' ? path : renderFilled(path, fill, id, document, getImageBox(layer, undefined));
}

function renderFilled(art: string, fill: FillSpec | undefined, id: string, document: SvgDocument, box: ImageBox) {
  if (!fill || fill.type === 'none' || art === '') {
    return art;
  }
  if (fill.type === 'solid') {
    const [red, green, blue] = [1, 3, 5].map(
      (offset) => Number.parseInt(fill.color.slice(offset, offset + 2), 16) / 255,
    );
    document.defs.push(
      `<filter id="${id}_fill" color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse" x="-512" y="-512" width="2048" height="2048"><feColorMatrix type="matrix" values="0 0 0 0 ${round(red ?? 0)} 0 0 0 0 ${round(green ?? 0)} 0 0 0 0 ${round(blue ?? 0)} 0 0 0 ${colorAlpha(fill.color)} 0"/></filter>`,
    );
    return `<g filter="url(#${id}_fill)">${art}</g>`;
  }
  // The gradient follows the placed square canvas, independent of the artwork's alpha bounds.
  const gradientId = `${id}_gradient`;
  document.defs.push(gradientMarkup(gradientId, fill, CanvasSize, box));
  if (!document.defs.includes(WhiteFilter)) {
    document.defs.push(WhiteFilter);
  }
  document.defs.push(
    `<mask id="${id}_mask" maskUnits="userSpaceOnUse" x="-512" y="-512" width="2048" height="2048"><g filter="url(#ic_white)">${art}</g></mask>`,
  );
  return `<rect x="-512" y="-512" width="2048" height="2048" fill="url(#${gradientId})" mask="url(#${id}_mask)"/>`;
}

const CanvasRegion = `x="0" y="0" width="${CanvasSize}" height="${CanvasSize}"`;

/** Sample the renderer's vertical smoothstep across the layer frame, including any SVG whitespace. */
function fadeMask(id: string, box: ImageBox, amount: number) {
  const height = (box.scale / 100) * CanvasSize;
  const top = (0.5 + box.y / 100) * CanvasSize - height / 2;
  const stops = [0, 0.25, 0.5, 0.75, 1].map((offset) => {
    const fade = 1 - offset * amount;
    const opacity = fade * fade * (3 - 2 * fade);
    return `<stop offset="${offset}" stop-color="white" stop-opacity="${round(opacity)}"/>`;
  });
  return (
    `<linearGradient id="${id}_fade" gradientUnits="userSpaceOnUse" x1="0" y1="${round(top)}" x2="0" y2="${round(top + height)}">${stops.join('')}</linearGradient>` +
    `<mask id="${id}_maskGlass" maskUnits="userSpaceOnUse" ${CanvasRegion}><rect ${CanvasRegion} fill="url(#${id}_fade)"/></mask>`
  );
}

/** Offset the alpha silhouette to light the top and bottom edges without blurring the artwork. */
function glassFilter(id: string, glass: GlassState) {
  const { specular, shadow, effects } = glass;
  const passes: Array<string> = [];
  const merge = ['SourceGraphic'];
  if (shadow.enabled && shadow.value > 0) {
    const opacity = round((LayerShadow.neutralOpacity * shadow.value) / 100);
    passes.push(
      `<feGaussianBlur in="SourceAlpha" stdDeviation="${round(LayerShadow.radius * Material.blurMax)}"/>`,
      `<feOffset dy="${LayerShadow.offsetY}"/>`,
      '<feComposite in2="SourceAlpha" operator="out" result="drop"/>',
      `<feFlood flood-color="black" flood-opacity="${opacity}"/>`,
      '<feComposite in2="drop" operator="in" result="shadow"/>',
    );
    merge.unshift('shadow');
  }
  if (specular && glass.specularIntensity > 0) {
    const light = glass.specularIntensity / 100;
    const edge = (name: string, dx: number, dy: number, color: string, strength: number, outside = false) => {
      const opacity = round(Math.min(1, Math.max(0, light * strength)));
      if (opacity === 0) {
        return;
      }
      const [a, b] = outside ? ['shift', 'SourceAlpha'] : ['SourceAlpha', 'shift'];
      passes.push(
        `<feOffset in="SourceAlpha" dx="${dx}" dy="${dy}" result="shift"/>`,
        `<feComposite in="${a}" in2="${b}" operator="arithmetic" k2="1" k3="-1" result="edge"/>`,
        `<feFlood flood-color="${color}" flood-opacity="${opacity}"/>`,
        `<feComposite in2="edge" operator="in" result="${name}"/>`,
      );
      if (outside) {
        merge.unshift(name);
      } else {
        merge.push(name);
      }
    };
    const outside = specular !== 'inside';
    edge('left', 4, 0, 'black', (0.12 * effects.darklight) / 100, outside);
    edge('right', -4, 0, 'black', (0.12 * effects.darklight) / 100, outside);
    edge('key', 0, 6, 'white', (0.7 * effects.keyHighlight) / 100);
    edge('fill', 0, -6, 'white', (0.45 * effects.fillHighlight) / 100);
  }
  if (!passes.length) {
    return '';
  }
  const nodes = merge.map((name) => `<feMergeNode in="${name}"/>`).join('');
  return `<filter id="${id}_glass" filterUnits="userSpaceOnUse" ${CanvasRegion} color-interpolation-filters="sRGB">${passes.join('')}<feMerge>${nodes}</feMerge></filter>`;
}

/** Use the gradient of the softened silhouette as a two-channel refraction map.
 * Each channel is neutral at 0.5. The bevel controls how far the bend reaches into the shape. */
function displacementMap(bevel: number) {
  // Most of a Gaussian's falloff fits within three standard deviations of the rim.
  const height = Math.min(
    Material.heightMin + Material.heightRange,
    Math.max(Material.heightMin, (CanvasSize * bevel) / 100),
  );
  const width = round(height / 3);
  function derivative(axis: 'horizontal' | 'vertical') {
    const horizontal = axis === 'horizontal';
    const offset = horizontal ? 'dx' : 'dy';
    const red = horizontal ? 1 : 0;
    const green = horizontal ? 0 : 1;
    return [
      `<feOffset in="soft" ${offset}="${-width}" result="ahead"/>`,
      `<feOffset in="soft" ${offset}="${width}" result="behind"/>`,
      '<feComposite in="ahead" in2="behind" operator="arithmetic" k2="1" k3="-1" k4=".5"/>',
      `<feColorMatrix values="0 0 0 ${red} 0 0 0 0 ${green} 0 0 0 0 0 0 0 0 0 0 1" result="${axis}"/>`,
    ];
  }
  return [
    `<feGaussianBlur in="SourceAlpha" stdDeviation="${width}" result="soft"/>`,
    ...derivative('horizontal'),
    ...derivative('vertical'),
    '<feComposite in="horizontal" in2="vertical" operator="arithmetic" k2="1" k3="1" result="normals"/>',
  ];
}

/** Sample only local SVG elements below the glass. Keep the source artwork sharp above this pass. */
function backdropFilter(id: string, glass: GlassState, backdrop: string, document: SvgDocument) {
  const strength = glass.refractionEnabled ? Math.max(-1, Math.min(1, glass.effects.refraction / 100)) : 0;
  const blur = glass.blur.enabled ? (glass.blur.value * Material.blurMax) / 100 : 0;
  if (!backdrop || (!strength && !blur)) {
    return '';
  }
  const passes = [`<feImage xlink:href="#${id}_below" ${CanvasRegion} result="scene"/>`];
  if (strength) {
    passes.push(
      ...displacementMap(glass.effects.bevel),
      `<feDisplacementMap in="scene" in2="normals" xChannelSelector="R" yChannelSelector="G" scale="${round(strength * Material.strengthMax)}" result="bent"/>`,
    );
  }
  if (blur) {
    passes.push(
      `<feGaussianBlur in="${strength ? 'bent' : 'scene'}" stdDeviation="${round(blur)}" edgeMode="duplicate"/>`,
    );
  }
  passes.push('<feComposite in2="SourceAlpha" operator="in"/>');
  document.defs.push(
    `<g id="${id}_below">${backdrop}</g>`,
    `<filter id="${id}_lens" filterUnits="userSpaceOnUse" ${CanvasRegion} color-interpolation-filters="sRGB">${passes.join('')}</filter>`,
  );
  document.glass = true;
  return `<use xlink:href="#${id}_shape" filter="url(#${id}_lens)"/>`;
}

function wrapPresentation(body: string, layer: LayerSpec) {
  if (body === '') {
    return '';
  }
  const opacity =
    layer.opacity === undefined || layer.opacity === 100 ? '' : ` opacity="${round(layer.opacity / 100)}"`;
  const blend =
    layer.blendMode === undefined || layer.blendMode === 'normal' ? '' : ` style="mix-blend-mode:${layer.blendMode}"`;
  return opacity === '' && blend === '' ? body : `<g${opacity}${blend}>${body}</g>`;
}

// Liquid Composer's default scale for an SVG whose natural size cannot be read, and for a layer without src.
const DefaultSvgScale = 80;

const fullBleed: ImageBox = { scale: 100, x: 0, y: 0 };

function getLayoutTransform(scale: number, x: number, y: number, rotation = 0) {
  const turn = rotation ? ` rotate(${round(rotation)})` : '';
  const factor = scale / 100;
  const centerX = CanvasSize / 2 + (x / 100) * CanvasSize;
  const centerY = CanvasSize / 2 + (y / 100) * CanvasSize;
  return `translate(${round(centerX)} ${round(centerY)})${turn} scale(${round(factor)}) translate(${-CanvasSize / 2} ${-CanvasSize / 2})`;
}

const WhiteFilter =
  '<filter id="ic_white" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1 0"/></filter>';

const SkippedRootAttributes = new Set(['xmlns', 'width', 'height', 'x', 'y', 'viewBox', 'version', 'baseProfile']);

/** Collects defs and namespace declarations while layers are placed into one 1024 × 1024 document. */
class SvgDocument {
  readonly defs: Array<string> = [];
  private readonly namespaces = new Map<string, string>([['xmlns:xlink', 'http://www.w3.org/1999/xlink']]);
  private index = 0;
  glass = false;

  nextIndex() {
    return this.index++;
  }

  /** Places an SVG at a Liquid Composer layout, prefixing its IDs with `prefix` so layers cannot collide. */
  place(source: ValidatedSvg, prefix: string, box: ImageBox, vector?: VectorArtwork) {
    const svg = vector?.svg ?? source;
    for (const [name, value] of svg.rootAttributes) {
      if (name.startsWith('xmlns:') && !this.namespaces.has(name)) {
        this.namespaces.set(name, value);
      }
    }
    const ids = new Set(
      [...svg.content.matchAll(/\sid\s*=\s*(?:"([^"]+)"|'([^']+)')/g)].map((match) => match[1] ?? match[2] ?? ''),
    );
    const rename = (markup: string) => namespaceIds(markup, ids, `${prefix}-`);
    const attributes = svg.rootAttributes
      .filter(([name]) => !SkippedRootAttributes.has(name) && !name.startsWith('xmlns:'))
      .map(([name, value]) => ` ${name}="${escapeAttribute(name === 'id' ? `${prefix}-${value}` : rename(value))}"`)
      .join('');

    // Contain-fit into the 1024 canvas, then scale around the canvas center and offset, as Liquid Composer does.
    const { width, height } = source.naturalSize;
    // The source frame determines scale. Extend its viewport equally around the same center.
    const fit = Math.min(CanvasSize / width, CanvasSize / height) * (1 + 2 * (vector?.padding ?? 0));
    const fittedWidth = width * fit;
    const fittedHeight = height * fit;
    const { minX, minY } = svg.viewBox;
    const viewBox = `${minX} ${minY} ${svg.viewBox.width} ${svg.viewBox.height}`;
    const nested = `<svg x="${round((CanvasSize - fittedWidth) / 2)}" y="${round((CanvasSize - fittedHeight) / 2)}" width="${round(fittedWidth)}" height="${round(fittedHeight)}" viewBox="${viewBox}"${attributes}>${rename(svg.inner)}</svg>`;
    return `<g transform="${getLayoutTransform(box.scale, box.x, box.y, box.rotation)}">${nested}</g>`;
  }

  serialize(body: string, size = CanvasSize, outputSize = size) {
    const origin = (CanvasSize - size) / 2;
    const namespaces = [...this.namespaces].map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`).join('');
    const defs = this.defs.length > 0 ? `<defs>${this.defs.join('')}</defs>` : '';
    return `<svg xmlns="http://www.w3.org/2000/svg"${namespaces} width="${outputSize}" height="${outputSize}" viewBox="${origin} ${origin} ${size} ${size}">${defs}${body}</svg>`;
  }
}

/** Flatten just the plate, so the foreground still refracts the complete background. */
export function compositePlate(
  base: BackgroundSpec,
  image: ValidatedSvg | undefined,
  overlay: BackgroundSpec | undefined,
): ValidatedSvg {
  const document = new SvgDocument();
  const paint = (id: string, fill: BackgroundSpec) => {
    document.defs.push(gradientMarkup(id, getBackgroundGradient(fill), CanvasSize, fullBleed));
    return `<rect width="100%" height="100%" fill="url(#${id})"/>`;
  };
  const under = image ? document.place(image, 'fallback', fullBleed) : paint('fallback', base);
  const body = '<rect width="100%" height="100%" fill="#FFFFFF"/>' + under + (overlay ? paint('overlay', overlay) : '');
  const result = inspectSvg(document.serialize(body), 'background');
  if (result instanceof AssetError) {
    throw result;
  }
  return result;
}

// SVG interpolates RGB separately from opacity. Give each side of a clear stop
// its neighbor's hue, and sample ramps whose color and nonzero alpha both vary.
function svgGradientStops(gradient: LinearGradient) {
  const sorted = gradient.stops.toSorted((a, b) => a.offset - b.offset);
  return sorted.flatMap((stop, index) => {
    const previous = sorted[index - 1];
    const next = sorted[index + 1];
    const alpha = colorAlpha(stop.color);
    if (!alpha) {
      return [previous, next].flatMap((neighbor) =>
        neighbor ? [{ offset: stop.offset, color: neighbor.color.slice(0, 7) + '00' }] : [],
      );
    }
    if (
      !next ||
      next.offset === stop.offset ||
      !colorAlpha(next.color) ||
      alpha === colorAlpha(next.color) ||
      stop.color.slice(0, 7) === next.color.slice(0, 7)
    ) {
      return [stop];
    }
    return Array.from({ length: 16 }, (_, i) => ({
      offset: stop.offset + ((next.offset - stop.offset) * i) / 16,
      color: interpolateColor(stop.color, next.color, i / 16),
    }));
  });
}

function gradientMarkup(id: string, gradient: LinearGradient, size: number, box: ImageBox) {
  const { start, stop } = gradientLine(gradient.angle);
  const coordinate = (value: number, offset: number) =>
    round(size * (0.5 + (offset + (value - 0.5) * box.scale) / 100));
  const stops = svgGradientStops(gradient)
    .map(({ offset, color }) => {
      const alpha = colorAlpha(color);
      const rgb = color.startsWith('#') ? color.slice(0, 7) : color;
      return `<stop offset="${offset}" stop-color="${rgb}"${alpha < 1 ? ` stop-opacity="${alpha}"` : ''}/>`;
    })
    .join('');
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${coordinate(start.x, box.x)}" y1="${coordinate(start.y, box.y)}" x2="${coordinate(stop.x, box.x)}" y2="${coordinate(stop.y, box.y)}">${stops}</linearGradient>`;
}

/** Give fill-only layers a standalone vector silhouette in Apple's image-based layout. */
export function squircleVector(rotation: number, size: number, gradient?: LinearGradient) {
  const document = new SvgDocument();
  const body = renderSquircleLayer(
    { layout: { ...fullBleed, rotation }, fill: gradient ?? { type: 'solid', color: '#FFFFFF' } },
    'art',
    document,
  );
  return document.serialize(body, size);
}

/** Keep rotated vectors editable in formats whose placement fields only encode scale and translation. */
export function rotatedVector(
  svg: ValidatedSvg,
  rotation: number,
  size: number,
  gradient?: LinearGradient,
  vector?: VectorArtwork,
) {
  const document = new SvgDocument();
  const artwork = document.place(svg, 'art', { ...fullBleed, rotation }, vector);
  return document.serialize(renderFilled(artwork, gradient, 'art', document, fullBleed), size);
}

export function namespaceIds(markup: string, ids: ReadonlySet<string>, prefix: string) {
  if (ids.size === 0) {
    return markup;
  }
  const renamed = (id: string) => (ids.has(id) ? `${prefix}${id}` : id);
  return markup
    .replaceAll(
      /(\sid\s*=\s*)(["'])([^"']+)\2/g,
      (_, head: string, quote: string, id: string) => `${head}${quote}${renamed(id)}${quote}`,
    )
    .replaceAll(
      /url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g,
      (_, quote: string, id: string) => `url(${quote}#${renamed(id)}${quote})`,
    )
    .replaceAll(
      /(\s(?:xlink:)?href\s*=\s*)(["'])#([^"']+)\2/g,
      (_, head: string, quote: string, id: string) => `${head}${quote}#${renamed(id)}${quote}`,
    );
}

function escapeAttribute(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

function round(value: number) {
  return Number(value.toFixed(4));
}

// Geometry of Liquid Composer's continuous-corner squircle (`roundedSquirclePath`), as fractions of the corner radius.
const SquircleGeometry = (() => {
  const arcAngle = (Math.PI / 4) * 0.52866;
  const straight = Math.sin((Math.PI / 4) * 0.47134) * Math.SQRT2;
  const c = Math.tan(arcAngle / 2) * Math.cos(arcAngle);
  const d = c * Math.tan(arcAngle);
  const p = 1.52866;
  const third = (p - straight - c - d) / 3;
  return { p, a: 2 * third, b: third, c, d };
})();
const SquircleRadiusRatio = 0.26;

function formatPoint([x, y]: readonly [number, number]) {
  return `${round(x)} ${round(y)}`;
}

/** Ports Liquid Composer's squircle outline to SVG path data for a `size` × `size` square at the origin. */
export function getSquirclePath(size: number) {
  const { p, a, b, c, d } = SquircleGeometry;
  const radius = Math.min(SquircleRadiusRatio, 0.5 / p) * size;
  const u = p - a - b - c;
  const corners = [
    [size, 0, -1, 0, 0, 1],
    [size, size, 0, -1, -1, 0],
    [0, size, 1, 0, 0, -1],
    [0, 0, 0, 1, 1, 0],
  ] as const;
  const commands = [`M${formatPoint([p * radius, 0])}`];
  for (const [cornerX, cornerY, ex, ey, fx, fy] of corners) {
    const point = (along: number, across: number): [number, number] => [
      cornerX + (along * ex + across * fx) * radius,
      cornerY + (along * ey + across * fy) * radius,
    ];
    const [centerX, centerY] = point(1, 1);
    const arcStart = point(u, d);
    const arcEnd = point(d, u);
    const startAngle = Math.atan2(arcStart[1] - centerY, arcStart[0] - centerX);
    const endAngle = Math.atan2(arcEnd[1] - centerY, arcEnd[0] - centerX);
    const sweep = (((endAngle - startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    commands.push(
      `L${formatPoint(point(p, 0))}`,
      `C${formatPoint(point(p - a, 0))} ${formatPoint(point(p - a - b, 0))} ${formatPoint(arcStart)}`,
      `A${round(radius)} ${round(radius)} 0 ${sweep > Math.PI ? 1 : 0} 1 ${formatPoint(arcEnd)}`,
      `C${formatPoint(point(0, p - a - b))} ${formatPoint(point(0, p - a))} ${formatPoint(point(0, p))}`,
    );
  }
  return `${commands.join('')}Z`;
}

// Run with Node 24+ to regenerate the editor schema from the runtime validator.
import { writeFile } from 'node:fs/promises';
import { Schema } from 'effect';
import { IconDocumentSchema } from '../src/recipe/document-schema.ts';

const { schema, definitions } = Schema.toJsonSchemaDocument(IconDocumentSchema, { onExcessProperty: 'error' });
const document = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Icon Studio Document',
  ...schema,
  $defs: definitions,
};
await writeFile(new URL('../../../docs/icon.schema.json', import.meta.url), JSON.stringify(document, null, 2) + '\n');

import { describe, expect, it } from "vitest";
import { buildKnowledgeTools } from "../knowledge-tools.js";
import { buildNoteTools } from "../note-tools.js";

/**
 * FR-006, SC-007 (specs/025-notes-canvas): people's notes are reached through the tools an agent already has, whose names,
 * descriptions and schemas are the same to the byte. Every chat is sent these whether or not it ever opens a note.
 */

const TEXT = [
  '{"name":"list_notes","description":"List Markdown Notes and folders; optional text query.","inputSchema":{"type":"object","properties":{"query":{"type":"string"}},"required":[]}}',
  '{"name":"read_note","description":"Read one Markdown Note and its revision.","inputSchema":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}',
  '{"name":"create_note","description":"Create a Markdown Note in knowledge/.","inputSchema":{"type":"object","properties":{"title":{"type":"string"},"body":{"type":"string"},"folder":{"type":"string"}},"required":["title"]}}',
  '{"name":"update_note","description":"Update a Note using its expected revision.","inputSchema":{"type":"object","properties":{"path":{"type":"string"},"expectedRevision":{"type":"string"},"title":{"type":"string"},"body":{"type":"string"},"append":{"type":"string"}},"required":["path","expectedRevision"]}}',
  '{"name":"search_knowledge","description":"Search knowledge/ and docs/ markdown; snippets only.","inputSchema":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}}',
];

describe("the note tools and search_knowledge", () => {
  it("are described as they were before there were people's notes", () => {
    const tools = [...buildNoteTools(), ...buildKnowledgeTools().filter((tool) => tool.name === "search_knowledge")];
    expect(tools.map(({ name, description, inputSchema }) => JSON.stringify({ name, description, inputSchema }))).toEqual(TEXT);
  });
});

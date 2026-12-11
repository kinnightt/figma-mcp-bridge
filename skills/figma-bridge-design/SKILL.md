---
name: figma-bridge-design
description: Use when creating or editing designs in Figma through the figma-bridge MCP server (screens, cards, buttons, layouts).
---

# Designing through Figma MCP Bridge

Design rules when you create or edit layouts (follow them unless the user explicitly asks otherwise):
1. Build with auto layout. Every container is a frame with layoutMode HORIZONTAL or VERTICAL, padding and itemSpacing; size children with layoutSizingHorizontal / layoutSizingVertical (FILL or HUG). Prefer build_tree (or create_frame with layoutMode) over positioning by x/y.
2. NEVER draw a separate rectangle as a background, card, button, chip or plate. Put the fill, corner radius, stroke and effects on the frame that holds the content. Rectangles are only for real shapes (image placeholder, divider, decoration).
3. Use absolute positions only for elements that really overlap.
4. Reuse the styles, variables and components that already exist in the file.

Example of rule 2: a button is ONE frame (auto layout, padding, fill, corner radius) with a text child, not a rectangle with text on top.

After building, look at the result (`returnScreenshot: true`) and fix what is broken.

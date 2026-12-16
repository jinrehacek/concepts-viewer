# Penrelay

## The first drawing

Someone has a Concepts drawing and wants to read it on a laptop. Exporting a large PDF can lose
the detail they need. The first test of this app is whether they can open the original, zoom into
a handwritten calculation and keep working. They should never have to set up a meeting to do that.

The library is the starting place. Keep recent drawings, folders, file opening and a blank canvas
easy to find. A person working alone should be able to ignore every collaboration feature.
Plan a **Talk & Chalk** button in the library that opens the classroom. Keep the boards from
previous lessons there so a pair can pick up where they left off.

## A lesson worth testing

1. Write on a tablet and share the laptop's synchronized view through an existing call. Check
   legibility, latency and recovery when the tablet loses Wi-Fi.
2. Invite one other person. They can look back at an earlier equation, point to a specific step
   and return to the presenter. Test a phone photo of their work alongside spaced PDF pages.
3. Reopen the same room next week and find the previous board. Check that the presenter can
   browse another document privately without moving everyone else.

These are design targets. Compare manual return, a small live preview and a gentle return when
writing resumes. Cancel automatic motion if the reader takes control. Test different aspect ratios
before choosing a default. A pair of classmates should be able to swap roles without a classroom
setup. Permissions and automatic camera behavior remain open.

## Platform and interaction

Design for laptop, Wacom and tablet with a pen. Preserve familiar Concepts gestures where they
work. Measure pen response on real hardware. Phones should support reading, following and pointing.
Separate interface components from the drawing loop. Keep new tools in focused TypeScript modules.

## Scope and ownership

Aim for a self-hostable app where guests can open, edit and export a file without registering.
Be explicit about uploads. Preserve annotations when the source changes. Explore local decoding
and offline creation before promising a fully local workflow.

Keep calls optional. If video proves useful, test movable rectangular tiles, a collapsible strip
and picture-in-picture. A separate teaching service and native clients are open questions.
The paginated PDF reader remains a separate project.

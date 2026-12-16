# How the data pack got smaller

**Status:** draft for discussion, 2026-12-16. Sizes are those of the committed files. The exact layouts are in [`PACK_FORMAT.md`](../PACK_FORMAT.md).

## The short version

The site has no server that answers questions. The browser downloads files holding every answer and looks things up, so loading time is mostly the size and order of those files.

We made three kinds of change:

1. **Order:** send what the first map needs, then the rest.
2. **Repetition:** store each fact once and point to it.
3. **Prediction:** where a value can be guessed from its neighbours, store only how far off the guess is.

Brotli, the compression built into every browser, runs last on every file. It is good at spotting repeated text, but it does not know that a train's distance and its travel time are related. Most of the recent savings come from rewriting the data so that those relationships turn into repetition Brotli can see.

## What is in the pack

| File | What it holds | Needed for |
|---|---|---|
| Shared | Track shapes, cities, stations, train names | First map |
| Flow map (one per direction) | Trains per track section, for each of 102 cities | First map |
| Train tables (one per direction) | Every departure, its stops and its route | Departures, animation |
| Timetable | Every train's stops and times | Departures, animation |
| Track lengths | Distance along each track | Animation |

## The sizes over time

KB are thousands of bytes, after Brotli. "One visit" is all the data an outbound visit loads, without the page, fonts and code.

| Date | Change | Before first map | One visit |
|---|---|---|---|
| 24 Oct | Before the first redesign | 2,072 | 3,934 |
| 24 Oct | Step 1: renumber, store differences, share routes | 1,102 | 3,078 |
| 25 Oct | Full timetable export: about 11,000 trains | 1,214 | 3,676 |
| 27 Oct | Step 2: tables as columns | 1,215 | 3,430 |
| 13 Dec | Step 3: lengths computed in the pipeline | 2,004 | 4,302 |
| 15 Dec | Step 4: first map split from the animation | 1,166 | 4,309 |
| 16 Dec | Step 5: smaller flow maps and track shapes | 810 | 3,953 |
| 16 Dec | Step 5: plus the starter file for 广州 | 385 | 4,306 |
| 16 Dec | Step 6: smaller timetable and tables | 385 | 2,973 |
| 16 Dec | Step 7: track lengths rounded to 1 m | 385 | 2,390 |
| 16 Dec | Step 8: the starter file in the step 5 formats | **264** | **2,268** |

The pack did not only shrink. It grew when we added trains, and again when we moved calculations out of the browser. Those were choices about correctness, and each was followed by work to win the space back.

## Step 1: stop repeating yourself (October)

The first version was plain JSON: easy to read, with a lot of repetition. Three changes cut the first map's data almost in half.

- **Renumbered track sections.** Sections along a line got consecutive numbers, so a route reads 500, 501, 502 rather than scattered ids.
- **Stored differences.** 500, 501, 502 becomes 500, +1, +1. Long runs of +1 compress to almost nothing.
- **One route per train.** A train that calls at ten cities had its route stored for each of them. Now the route is stored once, and each city records where it joins.

The timetable also moved out of the first load.

## Step 2: columns instead of rows (27 October)

The reason was memory: mobile tabs were crashing while turning the tables into millions of small objects.

The tables moved from rows (`train, time, distance`, then the next train) to columns (all trains, all times, all distances). The browser uses the columns as they arrive. Similar values also sit side by side, so the outbound table shrank by 13%.

## Step 3: a deliberate step back (13 December)

The browser was still working out some facts, such as track lengths. We moved them into the pipeline so there is one source of truth. That added about 750 KB to the shared file. It was right for correctness and bad for loading, which led to step 4.

## Step 4: order (15 December)

Only the animation needs track lengths, so they moved to their own file that loads after the map. No data was removed, but the first map needed 42% less.

## Step 5: smaller data for the first map (16 December)

**Flow maps, 36% smaller.** Three ideas:

- **Runs.** Neighbouring sections usually carry the same trains. Instead of repeating the counts for each, store "the next 12 sections are the same".
- **Guess the time from the distance.** Both sides use the same simple rule, and the file holds only the error.
- **Drop what adds up.** The total is the sum of the train types, so it is not stored.

**Track shapes, 27% off the shared file.** This one replaces Brotli for the shapes with our own coder:

- **Track tends to carry straight on.** The next point is guessed from the last direction, and the file stores the correction.
- **Lines meet.** The end of a line is often the end of another, so it is stored as "the third nearest known end point".
- **Shared stretches.** Where several lines of the grey background network use the same track, the shape is stored once.

**A starter file for 广州.** A 353 KB file holds only what the opening map draws. When the full data arrives, it replaces the starter whole. We chose replacing over merging because merging adds many more states that can go wrong.

Measured on slow 4G with a slowed processor, step 5 moves the live map from 9.7 s to 5.3 s, for the same total download.

## Step 6: smaller timetable and tables (16 December)

**Timetable, 625 to 179 KB.** Whole trains rarely repeat: 84% have a unique set of stops. The legs between stations do. So the distance comes from the last train on that leg, the running time from the last similar train, and the speed from distance and time. Only the corrections are stored.

**Tables, 1,672 to 785 KB.** Two ideas:

- **Point to the timetable.** Departure and arrival times were stored in both files. The tables now refer to the stop in the timetable.
- **Routes as station-to-station legs.** Trains between the same two stations nearly always use the same track. Each leg is stored once, and a route is a list of legs.

The price is an order: the tables cannot be read until the timetable is in.

## Step 7: track lengths to the metre (16 December)

**846 to 263 KB.** The lengths were stored to far more digits than anyone can see. Now each distance along a track is rounded to the metre and stored as the step from the point before, a small whole number. This is the only step that gives up any precision. A train moves by 0.28 m typically and 4.5 m at most, about a tenth of a pixel at the closest zoom.

## Step 8: the starter file in the step 5 formats (16 December)

**353 to 232 KB.** The starter first shipped as JSON. It now holds its two parts in the formats above (track shapes for its geometry, the flow map format for its cities) inside a small container, with no new coder. Unpacking the track shapes costs about 0.19 s on a slowed processor where the JSON took 0.02 s, but the smaller download more than pays for it on slow 4G. The browser also stopped turning unpacked points back into text only to read the text again. The live map moves from 5.3 s to 4.8 s.

## Step 9: the national view (16 December)

**1,831 to 598 KB** for the three national files, with the step 6 ideas: the index points to the timetable's stops for each train's cities and times (422 KB of them became about 26 KB), routes are stored as station-to-station legs (the trains file and the index's sections), and each train's entry times are stored in the order it reaches the sections, as steps from the time before.

| File | Before | After |
|---|---|---|
| National index (filters) | 525 | 125 |
| National entries (flows by the minute) | 941 | 364 |
| National trains (animation) | 364 | 109 |

Only one value is rounded: the lengths of the few track pieces only the national trains use, to the metre as in step 7. A national visit also leaves the departure tables until the filters' data is in. On slow 4G the national map and its filters are ready at 10.0 s instead of 11.3 and 11.6 s, and the animation at 17.1 s instead of 20.8 s; a national visit downloads 2,855 KB instead of 3,243 KB (3,317 instead of 4,519 with the animation). National mode keeps about 18 MB less in memory.

## What we tried and left out

| Idea | Result | Why not |
|---|---|---|
| Predict each train's next track section | 185 KB smaller | About 2.2 s to unpack on a slow phone |
| Build the inbound tables from the outbound ones | 347 KB smaller | Helps only visitors who switch direction |
| Slightly less precise track shapes | about 36 KB smaller | Too little for the trouble |
| Grammar compression of routes (Re-Pair) | 98 KB **bigger** | Brotli already does better |
| Stronger general compressors | Not tested | The browser would need our own unpacker |
| Sending cities one by one and merging | Not built | Too complicated |

## What we learned

- **Knowing the data beats a stronger compressor.** Tuning Brotli gained 0.1%. Pointing to the timetable and reusing legs halved the tables.
- **Small is not the same as fast.** The best route compressor lost to one that unpacks about 40 times faster.
- **Order can matter more than size.** Step 4 removed nothing and still cut the wait.
- **Custom formats need proof.** Every build decodes each file and compares it with the plain JSON, and refuses to write a file that differs.

## Is this optimal?

No, but it is close to where the effort stops paying for itself. We have not measured the theoretical limit. Points to discuss:

1. **Track lengths: is 1 m the right rounding?** The other options were tighter storage with nothing lost (about 653 KB), 1 cm (353 KB, trains move by 4.6 cm at most) and computing the lengths in the browser (about 41 KB, but it undoes step 3).
2. **Is the track shape format worth its complexity?** It is the hardest one to maintain, and it takes about 0.3 s to unpack on a slow phone. It saves 155 KB.
3. **The starter file's unpacking is now the longest task before the map** (about 0.12 s on a slowed processor, the grey network's track shapes in one piece). Splitting that stream would shorten it, at the price of a format change.
4. **Which cities deserve a starter file?** Each adds a file to the pack but costs other visitors nothing.

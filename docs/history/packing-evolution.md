# How the site got faster to load

**Status:** up to date with the live site, 2026-12-17. Steps 1 to 9 are about the data, steps 10 to 13 about the rest of the page and the order things arrive in. Sizes are those of the committed files. The exact layouts are in [`PACK_FORMAT.md`](../PACK_FORMAT.md).

## The short version

On a slow 4G phone the map used to take about 11 s to appear. It now takes about 4 s, and a whole visit downloads about half as much.

| Slow 4G phone, first visit | 15 December | 17 December |
|---|---|---|
| Something on screen | 3.4 s | 1.0 s |
| Map drawn | 11.2 s | 4.0 s |
| Downloaded before the map | 1,874 KB | 533 KB |
| Whole visit | 5,232 KB | 2,704 KB |

The first column was measured on a local copy, the second on the live site (median of five loads each, processor slowed 4 times), with slightly different scripts. Read the differences as approximate. This table counts everything, in units of 1,024 bytes; the data tables further down count only data files, in thousands of bytes.

The site has no server that answers questions. The browser downloads files holding every answer and looks things up, so loading time is mostly the size and order of those files.

For the data we made three kinds of change:

1. **Order:** send what the first map needs, then the rest.
2. **Repetition:** store each fact once and point to it.
3. **Prediction:** where a value can be guessed from its neighbours, store only how far off the guess is.

Brotli, the compression built into every browser, runs last on every file. It is good at spotting repeated text, but it does not know that a train's distance and its travel time are related. Most of the recent savings come from rewriting the data so that those relationships turn into repetition Brotli can see.

For everything else there were two: send less code, and never make the map wait for something it does not need.

## What arrives when

The live site on 17 December, slow 4G, a first visit that opens on 广州:

| Time | What has arrived | KB |
|---|---|---|
| 1.0 s | First part of the page: the opening screen shows | |
| 2.3 s | The whole page | 141 |
| 2.4 to 2.7 s | Coastline and first fonts | 108 |
| 3.6 s | Starter file for 广州 | 122 |
| 3.8 s | Map code | 162 |
| **4.0 s** | **Map drawn** | |
| 4.8 s | Grey background lines | 106 |
| 6.2 s | Google Analytics | 164 |
| 9.4 s | Full track shapes and flow map: every city works | 656 |
| 12.0 s | Timetable | 175 |
| 15.3 s | Departures table | 768 |
| 17.7 s | Track lengths: the 24h animation works | 258 |

## What is in the pack

| File | What it holds | Needed for |
|---|---|---|
| Starter (广州) | Only what the opening map draws | First map |
| Network | The grey background lines | Just after the first map |
| Shared | Track shapes, cities, stations, train names | Every other city |
| Flow map (one per direction) | Trains per track section, for each of 102 cities | Every other city |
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
| 16 Dec | Step 8: the starter file in the step 5 formats | 264 | 2,268 |
| 17 Dec | Step 13: the grey lines in their own file | **157** | **2,161** |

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

## Step 10: fonts and analytics (16 and 17 December)

- **Our own fonts.** The fonts came from Google and held far more characters than we show. We now serve files with only the characters the site uses: 327 KB instead of about 652 KB, with 77 KB of it before the map. The Chinese font is in four parts, and a normal visit loads two of them.
- **Analytics after the map.** Google's script is 163 KB and was competing with the map's data. It now loads once the map is up. A visitor who leaves before that is not counted.

## Step 11: something to look at straight away (16 December)

The page used to be blank until all of it had arrived and run. It now starts with the app's own opening screen as plain HTML, so the header, toolbar and empty map show at once. On slow 4G that moved the first thing on screen from 2.4 to 0.8 s, for 2.6 KB more page.

## Step 12: less code (16 and 17 December)

The map is drawn by a general library, deck.gl, and an audit showed that only 43% of the code we sent ran for the live map.

| Change | Effect |
|---|---|
| Leave out the library's WebGPU parts, which this map never uses | 15 KB less map code |
| Leave out other parts the map cannot reach, and run a second minifier | map code 226 to 165 KB, page 149 to 144 KB |
| Compress the map code ourselves, at the highest setting, instead of leaving it to the host | 159 to 131 KB for the largest file |
| Compress the page ourselves too | about 175 to 141 KB |
| Remove UI code nothing used | about 0.5 KB |

Compressing the page needed one extra step. Cloudflare unpacked it and compressed it again at a lower setting until we added a header, `no-transform`, that tells it to pass the page on as it is. We tried this on a hidden copy of the page first. The cost is that a program that cannot read Brotli gets the page uncompressed; every current browser can.

## Step 13: nothing in the map's way (17 December)

**The grey lines in their own file.** The faint grey railway network behind the map was almost half of the starter file, and came a second time with the full data. It now has its own file, sent once, straight after the map. The lines appear about a second after the map. The full data waits for them, for 3 seconds at most: sent side by side, the lines came 1.2 s later.

**The map code in one file.** The build had split off a 68-byte piece that the browser only asked for once the map code was running, so the map waited 0.6 s for a tiny file. This was hidden as long as the data arrived last, and showed up only once the starter got smaller.

| Slow 4G, same script, local copy | Map drawn | Grey lines drawn |
|---|---|---|
| Before | 4.6 s | 4.6 s |
| Grey lines in their own file | 4.3 s | 4.9 s |
| And the map code in one file | 3.8 s | 4.7 s |

Once everything has loaded, the map is pixel for pixel the same as before.

## What we tried and left out

| Idea | Result | Why not |
|---|---|---|
| Predict each train's next track section | 185 KB smaller | About 2.2 s to unpack on a slow phone |
| Build the inbound tables from the outbound ones | 347 KB smaller | Helps only visitors who switch direction |
| Slightly less precise track shapes | about 36 KB smaller | Too little for the trouble |
| Grammar compression of routes (Re-Pair) | 98 KB **bigger** | Brotli already does better |
| Stronger general compressors | Not tested | The browser would need our own unpacker |
| Sending cities one by one and merging | Not built | Too complicated |
| A smaller replacement for React | Not built | Declined |
| Removing the terminal look | 1.5 KB of page and 2.3 KB of map code | Too little; the look is worth more |

## What we learned

- **Knowing the data beats a stronger compressor.** Tuning Brotli gained 0.1%. Pointing to the timetable and reusing legs halved the tables.
- **Small is not the same as fast.** The best route compressor lost to one that unpacks about 40 times faster.
- **Order can matter more than size.** Step 4 removed nothing and still cut the wait.
- **Measure what the visitor sees.** Our timer first said the grey lines change saved 0.7 s. It stopped when the loading note went away; the map itself came only 0.3 s sooner. Timing the first real drawing is also what exposed the 68-byte file.
- **Fixing one wait uncovers the next.** The map appears when the last of several things is ready, so a change can look useless until another one lands.
- **Custom formats need proof.** Every build decodes each file and compares it with the plain JSON, and refuses to write a file that differs.

## Is this optimal?

No, but it is close to where the effort stops paying for itself. We have not measured the theoretical limit. Points to discuss:

1. **Track lengths: is 1 m the right rounding?** The other options were tighter storage with nothing lost (about 653 KB), 1 cm (353 KB, trains move by 4.6 cm at most) and computing the lengths in the browser (about 41 KB, but it undoes step 3).
2. **Is the track shape format worth its complexity?** It is the hardest one to maintain, and it takes about 0.3 s to unpack on a slow phone. It saves 155 KB.
3. **Which cities deserve a starter file?** Each adds a file to the pack but costs other visitors nothing.

## What could still be done

Everything before the map shares one slow connection, so on slow 4G each 10 KB less saves about 0.05 s. None of these is built or planned; the savings are estimates.

| Idea | Less before the map | Catch |
|---|---|---|
| Send the starter without the 1,240 city points that only set the opening zoom | about 10 KB | None visible |
| Leave out more unused library code | 5 to 10 KB | Each part needs testing |
| Load the coastline just after the map, like the grey lines | 33 KB | The coastline appears a moment later |
| Coarser lines in the starter until the full data replaces them | 15 to 25 KB | Lines shift slightly at the swap when zoomed in |
| A small painter for the first map, deck.gl taking over after | perhaps 0.5 s or more | Two renderers that must match exactly |
| Our own renderer instead of deck.gl | 100 KB or more | A large rewrite |

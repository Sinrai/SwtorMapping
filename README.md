# SWTOR Mapping

Interactive maps for *Star Wars: The Old Republic*.

**Open the map: https://sinrai.github.io/SwtorMapping/**

## URL Attributes

| Attribute | Values | Default | Effect |
| --- | --- | --- | --- |
| `zone` | folder name in `assets/`, e.g. `hoth`, `nar_shaddaa` | galaxy map | Zone to open |
| `zoom` | number | set per zone | Initial zoom level |
| `imperial`, `republic` | `1` / `0` | `1` | Show that faction's markers. Ignored on single-faction zones and Dantooine |
| `elite`, `beastmaster`, `loremaster`, `venture` | `1` / `0` | `0` | Show that marker layer |
| `researchers` | `1` / `0` | `1` | Show Lost Researchers (Dantooine, `zone=crash_site_outpost`) |
| `mode` | `normal`, `classic`, `expert` | `normal` | Venture mode |
| `debug` | `1` | off | Show the zoom level and map note coordinates |

The filters only set the starting state and can be changed in the Layers menu.

Example: [`?zone=hoth&republic=0&venture=1&mode=expert`](https://sinrai.github.io/SwtorMapping/?zone=hoth&republic=0&venture=1&mode=expert)

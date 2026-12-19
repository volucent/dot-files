# X-keys XK-16 vs. an existing ZSA Voyager — US, Dec 18, 2026

## What does the X-keys premium buy?

### Takeaway
**$115.95 extra** buys 16 dedicated, individually labeled buttons in a single long row, not a 4×4 pad. [PI Engineering US](https://piengineering.com/products/xbar16)

### Cited Findings
- The [XK-16 URL](https://piengineering.com/products/xk16) now redirects to [X-Bar Quick Keys 16-Stick (Classic)](https://piengineering.com/products/xbar16), SKU XKS-16-USB-R, $115.95. The [older XK-16](https://www.bhphotovideo.com/c/product/1032476-REG/x_keys_xk_0981_uck16_r_xk_16_stick_with_sixteen.html) is SKU XK-0981-UCK16-R.
- The current strip measures 14.25 × 0.9 × 0.65 inches, with replaceable legends, blue LEDs and wired USB-A (adapter for USB-C). Once programmed, it works as USB HID without a background app. [Specs](https://piengineering.com/products/xbar16) · [Hardware mode](https://piengineering.com/pages/macapp-download)
- [Free Mac setup app](https://apps.apple.com/us/app/x-keys-setup/id6446948270): macOS 10.14.6+ minimum, but [PI warns](https://piengineering.com/pages/macapp-download) that M2 and newer compatibility is not guaranteed. The [product specs](https://piengineering.com/products/xbar16) list programming only through macOS 13. PI also offers a [WebHID programmer](https://piengineering.com/pages/x-keys-web-app) in Chrome or Edge with offline preview.

### Inferences
- Buy it if you want visible one-press controls above the keyboard without holding or switching layers. On a recent Mac, check the exact model in the [web programmer](https://piengineering.com/pages/x-keys-web-app) before buying.

### Gaps
- No verified current US checkout price for the older SKU or hands-on test on recent Apple silicon.

## Can Voyager do the same for $0?

### Takeaway
**Try the Voyager first.** With Oryx and Hammerspoon already available, the same shortcuts and Mac actions cost $0 extra; the tradeoff is reaching them through a layer instead of separate buttons. [ZSA](https://blog.zsa.io/layers-explained/) · [Hammerspoon](https://www.hammerspoon.org/go/)

### Cited Findings
- Oryx supports momentary and toggle layers, plus onboard macros up to 24 steps with adjustable delays; longer macros require sign-in. [Layer Basics](https://blog.zsa.io/layers-explained/) · [ZSA macro update](https://blog.zsa.io/longer-oryx-macros/)
- Hammerspoon binds global key combinations to Lua callbacks, including window management. It needs Accessibility access. [Hotkey API](https://www.hammerspoon.org/docs/hs.hotkey.html) · [Setup and examples](https://www.hammerspoon.org/go/)

### Inferences
- Hold a thumb key for a 4×4 block of actions. Put simple shortcuts directly in Oryx; for a scripted action, have one key send ⌃⌥⌘Y and bind that chord with `hs.hotkey.bind({"ctrl","alt","cmd"}, "Y", myAction)` while Hammerspoon runs. [ZSA layers](https://blog.zsa.io/layers-explained/) · [Hammerspoon examples](https://www.hammerspoon.org/go/)

### Gaps
- Check for conflicts with existing bindings using [hs.hotkey.assignable](https://www.hammerspoon.org/docs/hs.hotkey.html#assignable).

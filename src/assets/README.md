# Provider icons

- `github.svg`: GitHub mark from [Primer Octicons](https://github.com/primer/octicons) (MIT).
- `gitlab.svg`: GitLab tanuki from [Devicon](https://github.com/devicons/devicon) (MIT).
- The names and logos are trademarks of their respective owners.

The PNG variants are generated from these SVGs for native tray menus, which do
not support SVG images consistently across platforms:

```sh
npx electron scripts/generate-provider-icons.cjs
```

# The main command wraps the dev server

People want to go back after the damage is done, so Last Good Take has to be running before that. `"dev": "lastgoodtake next dev"` in package.json means nobody has to remember it. (`lastgoodtake npm run dev` works from the terminal, but as the dev script itself it would start itself forever, so it is refused there.) It also tells Last Good Take which address belongs to this project, instead of guessing among the ports that are open.

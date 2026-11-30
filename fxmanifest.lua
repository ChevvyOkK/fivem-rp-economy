fx_version 'cerulean'
game 'gta5'

name 'fivem-rp-economy'
description 'Cash, bank, items and transfers that cannot be duplicated'
version '0.1.0'

-- Built by `npm run build` (esbuild): one bundle per side, no node_modules needed on the server.
server_script 'dist/server.js'
client_script 'dist/client.js'

-- The database layer every FiveM framework uses; queries are parameterised through it.
dependency 'oxmysql'

# The post

every vault looks fine in daylight.

in april a vault lost $399,000 because withdraw() never asked who was calling. the code was public the whole time. two lines, 714 and 715.

vaultlint reads the solidity behind a vault and lights up the line that drains it. paste any deployed address and it runs in your browser: it fetches the published source, compiles it with the real compiler, checks what the vault is set to, and prints you a banknote. put the lamp on it.

the settings matter. yearn's yusdt vault was fine line by line. it was pointed at the wrong market for three years, and $11.6 million left through that.

it was held over 28 vaults that were robbed since 2020, cream's $130 million included. the cause glows in 22.

the less flattering number: when the rules were frozen and shown 19 hacks they had never seen, they caught 2. the misses turned into new rules, and that's where most of the 22 comes from. both numbers are on the page, with every contract, so you can run it again.

it also read 22 vaults that nobody has drained, 31,792 lines. nothing serious in 20 of them.

a new kind of mistake can slip past it, and so can a stolen key. dark is not the same as safe. it's something to run before an audit, not instead of one.

hold yours up to it:
https://keerthivasan-venkitajalam.github.io/vaultlint/

code and all 28 cases:
https://github.com/Keerthivasan-Venkitajalam/vaultlint

voice: elevenlabs.io

#Solidity #SmartContracts #DeFi #Security #Ethereum

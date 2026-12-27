import btc from '@/assets/qr-btc.svg'
import eth from '@/assets/qr-eth.svg'

/** Where people can help pay for Aethertap. The same places are in the README and in GitHub's
 * FUNDING.yml; each wallet's picture is the QR code of its address. */
export const KO_FI = 'https://ko-fi.com/slightlyuselesscreations'
export const WALLETS = [
  { name: 'Bitcoin', address: 'bc1q83gy5tdnt267wwr5tdjzq2n9d4r0yznp6stpez', qr: btc },
  { name: 'Ethereum', address: '0xDf8751F392D5087B67134d2AFd8248a48aEf396A', qr: eth },
] as const

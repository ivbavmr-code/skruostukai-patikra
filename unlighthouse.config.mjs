// Greičio skenavimo nustatymai: telefonas, pavyzdžiai iš skirtingų puslapių tipų.
export default {
  site: 'https://skruostukai.lt',
  scanner: {
    device: 'mobile',
    maxRoutes: 60,
    samples: 1,
    exclude: ['/krepselis*', '/apmokejimas*', '/mano-paskyra*', '/virtuve*'],
  },
  outputPath: '.unlighthouse',
}

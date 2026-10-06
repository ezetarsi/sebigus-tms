import { describe, expect, it } from 'vitest'
import { direccionLegible, direccionParaBuscar, limpiarDireccion, nombreLegible, telefonosDe } from './destino'

describe('la dirección del destino, como la lee el chofer', () => {
  it('sin los "-" sueltos ni el código postal viejo entre comas', () => {
    expect(limpiarDireccion('LUJAN 2968, -, BARRACAS')).toBe('LUJAN 2968, BARRACAS')
    expect(limpiarDireccion('JUAN BAUTISTA ALBERDI 460 - PERICO, JUJUY, -, -')).toBe('JUAN BAUTISTA ALBERDI 460 - PERICO, JUJUY')
    expect(limpiarDireccion('CALLE 844 NRO. 2439 , -, SAN FRANCISCO SOLANO')).toBe('CALLE 844 NRO. 2439, SAN FRANCISCO SOLANO')
    expect(limpiarDireccion('JUAN MANUEL DE ROSAS 5158, 1174, SAN JUSTO')).toBe('JUAN MANUEL DE ROSAS 5158, SAN JUSTO')
  })

  it('la altura de la calle (4 cifras pegadas a la calle) se queda', () => {
    expect(limpiarDireccion('Pergamino 3751 Nave A, C1437 Cdad. Autónoma de Buenos Aires')).toBe('Pergamino 3751 Nave A, CABA')
  })

  it('los códigos postales repetidos y las formas de decir CABA', () => {
    expect(limpiarDireccion('Enrique Ochoa 228, C1437 C1437EOF C1437EOF')).toBe('Enrique Ochoa 228')
    expect(limpiarDireccion('Gral. Daniel Cerri 690, C1168ADB Cdad. Autónoma de Buenos Aires')).toBe('Gral. Daniel Cerri 690, CABA')
    expect(limpiarDireccion('CONSTITUCION 2523 , 1137, Capital Federal')).toBe('CONSTITUCION 2523, CABA')
    expect(limpiarDireccion('Av. Corrientes 1234, Ciudad Autónoma de Buenos Aires')).toBe('Av. Corrientes 1234, CABA')
    expect(limpiarDireccion('Av. Corrientes 1234, C.A.B.A.')).toBe('Av. Corrientes 1234, CABA')
    expect(limpiarDireccion('MATURIN 2449, 1416, CIUDAD AUTONOMA BUENOS AIRES')).toBe('MATURIN 2449, CABA')
    expect(limpiarDireccion('Pepirí 1327, CP1437 Cdad. Autónoma de Buenos Aires')).toBe('Pepirí 1327, CABA')
    // El guion que separaba la localidad no queda colgando.
    expect(limpiarDireccion('AV CORONEL ROCA 3321 - CABA')).toBe('AV CORONEL ROCA 3321, CABA')
    expect(limpiarDireccion('VALENTIN GOMEZ 3756 - PISO 1, 1191, CABA')).toBe('VALENTIN GOMEZ 3756 - PISO 1, CABA')
  })

  it('lo que Odoo repite va una sola vez', () => {
    expect(limpiarDireccion('Bartolomé Mitre 2316 Capital Federal Capital Federal Capital Federal, -, Capital Federal')).toBe('Bartolomé Mitre 2316, CABA')
    expect(limpiarDireccion('DE LOS CONSTITUYENTES AV. 3100 CABA, 1427, CABA')).toBe('DE LOS CONSTITUYENTES AV. 3100, CABA')
    expect(limpiarDireccion('HIPOLITO IRIGOYEN 1851 JOSE C. PAZ JOSE C. PAZ, 1665, JOSE C. PAZ')).toBe('HIPOLITO IRIGOYEN 1851 JOSE C. PAZ, JOSE C. PAZ')
    expect(limpiarDireccion('VIAMONTE 630, 0, SAN NICOLAS')).toBe('VIAMONTE 630, SAN NICOLAS')
    expect(limpiarDireccion('Corrientes 1170, 1043, caba')).toBe('Corrientes 1170, CABA')
    expect(limpiarDireccion('CALLE 12 1212')).toBe('CALLE 12 1212')
    // Sólo palabras enteras: el final de una altura o de un nombre no es una repetición.
    expect(limpiarDireccion('MITRE 1500 500')).toBe('MITRE 1500 500')
    expect(limpiarDireccion('BALBOA BOA')).toBe('BALBOA BOA')
  })

  it('la localidad no se repite si ya está (aunque esté escrita distinto)', () => {
    expect(direccionLegible('CONSTITUCION 2523 , 1137, Capital Federal', 'CABA')).toBe('CONSTITUCION 2523, CABA')
    expect(direccionLegible('Gral. Daniel Cerri 690, C1168ADB Cdad. Autónoma de Buenos Aires', 'Capital Federal')).toBe('Gral. Daniel Cerri 690, CABA')
    expect(direccionLegible('Av. Mitre 451, Berazategui', 'BERAZATEGUI')).toBe('Av. Mitre 451, Berazategui')
    expect(direccionLegible('LUJAN 2968, -, BARRACAS', 'CABA')).toBe('LUJAN 2968, BARRACAS · CABA')
    expect(direccionLegible('Calle 1', null)).toBe('Calle 1')
    expect(direccionParaBuscar('LUJAN 2968, -, BARRACAS', 'CABA')).toBe('LUJAN 2968, BARRACAS, CABA')
  })
})

describe('los teléfonos del destino', () => {
  it('dos números en el mismo campo: cada uno se puede llamar (no un número de 18 cifras)', () => {
    expect(telefonosDe('4941-0763 / 11 3158-9100')).toEqual([
      { ver: '4941-0763', tel: '49410763' },
      { ver: '11 3158-9100', tel: '1131589100' },
    ])
  })

  it('separados con guiones con espacios, dos espacios, comas o "y"', () => {
    expect(telefonosDe('2235455625 - 1165182211 - 2236019334 - +54 9 2236 94-2704').map((t) => t.tel)).toEqual(['2235455625', '1165182211', '2236019334', '+5492236942704'])
    expect(telefonosDe('1124153954 -1168029756 - 1160026281').map((t) => t.tel)).toEqual(['1124153954', '1168029756', '1160026281'])
    expect(telefonosDe('0362-4439020  0362-154712490').map((t) => t.tel)).toEqual(['03624439020', '0362154712490'])
    expect(telefonosDe('11 2391-1488, 11 6898-6017 y 4555-1234').map((t) => t.tel)).toEqual(['1123911488', '1168986017', '45551234'])
  })

  it('un número con guiones es uno solo; los repetidos y los pedazos se van', () => {
    expect(telefonosDe('011-4952-2940')).toEqual([{ ver: '011-4952-2940', tel: '01149522940' }])
    expect(telefonosDe('2915774739 / 2914146987 / 2915774739').map((t) => t.tel)).toEqual(['2915774739', '2914146987'])
    expect(telefonosDe('03414112699 / 1991').map((t) => t.tel)).toEqual(['03414112699'])
    expect(telefonosDe('4555-1234 int 22').map((t) => t.tel)).toEqual(['45551234'])
    expect(telefonosDe('')).toEqual([])
    expect(telefonosDe(null)).toEqual([])
  })
})

describe('el nombre del destino', () => {
  it('sin la calle que Odoo le pega cuando ya va en la dirección', () => {
    expect(nombreLegible('BKN GROUP S.R.L., CONSTITUCION 2574', 'CONSTITUCION 2574, 1254, Capital Federal')).toBe('BKN GROUP S.R.L.')
    expect(nombreLegible('WASSA S.R.L., MONTEAGUDO 763 DEPOSITO', 'MONTEAGUDO 763 DEPOSITO Capital Federal Capital Federal, 1044, Capital Federal')).toBe('WASSA S.R.L.')
    expect(nombreLegible('NUEVA ROMA SRL, LUJAN 2968', 'LUJAN 2968, -, BARRACAS')).toBe('NUEVA ROMA SRL')
  })

  it('si lo de después de la coma no es la dirección, queda entero', () => {
    expect(nombreLegible('PEREZ, JUAN', 'JUAN B. JUSTO 1234, CABA')).toBe('PEREZ, JUAN')
    expect(nombreLegible('ACME SA, SUCURSAL 2', 'CORRIENTES 1170, CABA')).toBe('ACME SA, SUCURSAL 2')
    expect(nombreLegible('TTE PUNILLA NORTE SRL', 'C. Gaspar M. de Jovellanos 1235')).toBe('TTE PUNILLA NORTE SRL')
    expect(nombreLegible('BKN GROUP S.R.L., CONSTITUCION 2574', null)).toBe('BKN GROUP S.R.L., CONSTITUCION 2574')
    expect(nombreLegible(null, 'X 1')).toBe('')
  })
})

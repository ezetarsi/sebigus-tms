/**
 * Lo inventado del modo demo: comercios, expresos, transportistas, choferes y barrios del AMBA. Todo de mentira pero
 * verosímil (jugueterías, bazares, cadenas, cotillones, librerías…), para mostrar el TMS sin los datos de verdad.
 */

/** Un barrio o localidad del AMBA donde se inventan clientes: centro, radio (m), código postal y cómo se escribe. */
export type Zona = { nombre: string; lat: number; lng: number; radioM: number; cp: string; localidad: string; peso: number }

export const ZONAS_CLIENTES: Zona[] = [
  // CABA
  { nombre: 'Palermo', lat: -34.5835, lng: -58.4235, radioM: 1600, cp: '1425', localidad: 'Capital Federal', peso: 4 },
  { nombre: 'Caballito', lat: -34.6185, lng: -58.4405, radioM: 1300, cp: '1405', localidad: 'Capital Federal', peso: 4 },
  { nombre: 'Flores', lat: -34.6295, lng: -58.4645, radioM: 1300, cp: '1406', localidad: 'Capital Federal', peso: 4 },
  { nombre: 'Once', lat: -34.6085, lng: -58.4065, radioM: 700, cp: '1032', localidad: 'Capital Federal', peso: 5 },
  { nombre: 'Belgrano', lat: -34.5615, lng: -58.4575, radioM: 1300, cp: '1428', localidad: 'Capital Federal', peso: 3 },
  { nombre: 'Villa Urquiza', lat: -34.5735, lng: -58.4885, radioM: 1200, cp: '1431', localidad: 'Capital Federal', peso: 2 },
  { nombre: 'Villa Devoto', lat: -34.6005, lng: -58.5125, radioM: 1100, cp: '1419', localidad: 'Capital Federal', peso: 2 },
  { nombre: 'Mataderos', lat: -34.6555, lng: -58.5015, radioM: 1100, cp: '1440', localidad: 'Capital Federal', peso: 2 },
  { nombre: 'Almagro', lat: -34.6075, lng: -58.4205, radioM: 900, cp: '1179', localidad: 'Capital Federal', peso: 2 },
  { nombre: 'Barracas', lat: -34.6455, lng: -58.3825, radioM: 900, cp: '1270', localidad: 'Capital Federal', peso: 2 },
  { nombre: 'Saavedra', lat: -34.5545, lng: -58.4885, radioM: 1000, cp: '1430', localidad: 'Capital Federal', peso: 1 },
  // Sur
  { nombre: 'Avellaneda', lat: -34.6635, lng: -58.3655, radioM: 1400, cp: '1870', localidad: 'Avellaneda', peso: 3 },
  { nombre: 'Lanús', lat: -34.7035, lng: -58.3925, radioM: 1600, cp: '1824', localidad: 'Lanús', peso: 3 },
  { nombre: 'Banfield', lat: -34.7445, lng: -58.3965, radioM: 1300, cp: '1828', localidad: 'Banfield', peso: 2 },
  { nombre: 'Lomas de Zamora', lat: -34.7605, lng: -58.4055, radioM: 1300, cp: '1832', localidad: 'Lomas de Zamora', peso: 2 },
  { nombre: 'Quilmes', lat: -34.7215, lng: -58.2555, radioM: 1500, cp: '1878', localidad: 'Quilmes', peso: 3 },
  { nombre: 'Bernal', lat: -34.7085, lng: -58.2805, radioM: 1100, cp: '1876', localidad: 'Bernal', peso: 2 },
  { nombre: 'Temperley', lat: -34.7755, lng: -58.3935, radioM: 1100, cp: '1834', localidad: 'Temperley', peso: 1 },
  // Oeste
  { nombre: 'Ramos Mejía', lat: -34.6435, lng: -58.5655, radioM: 1300, cp: '1704', localidad: 'Ramos Mejía', peso: 3 },
  { nombre: 'San Justo', lat: -34.6825, lng: -58.5595, radioM: 1300, cp: '1754', localidad: 'San Justo', peso: 2 },
  { nombre: 'Morón', lat: -34.6505, lng: -58.6195, radioM: 1400, cp: '1708', localidad: 'Morón', peso: 2 },
  { nombre: 'Haedo', lat: -34.6455, lng: -58.5945, radioM: 900, cp: '1706', localidad: 'Haedo', peso: 1 },
  { nombre: 'Ciudadela', lat: -34.6355, lng: -58.5375, radioM: 900, cp: '1702', localidad: 'Ciudadela', peso: 1 },
  // Norte
  { nombre: 'Vicente López', lat: -34.5265, lng: -58.4755, radioM: 1300, cp: '1638', localidad: 'Vicente López', peso: 2 },
  { nombre: 'Martínez', lat: -34.4905, lng: -58.5055, radioM: 1200, cp: '1640', localidad: 'Martínez', peso: 2 },
  { nombre: 'San Isidro', lat: -34.4715, lng: -58.5155, radioM: 1100, cp: '1642', localidad: 'San Isidro', peso: 1 },
  { nombre: 'San Martín', lat: -34.5755, lng: -58.5375, radioM: 1300, cp: '1650', localidad: 'San Martín', peso: 2 },
  { nombre: 'Villa Ballester', lat: -34.5485, lng: -58.5585, radioM: 1000, cp: '1653', localidad: 'Villa Ballester', peso: 1 },
]

/** Donde están los depósitos de los expresos (como en Producción: Pompeya, Soldati, Barracas). */
export const ZONAS_EXPRESOS: Zona[] = [
  { nombre: 'Nueva Pompeya', lat: -34.6555, lng: -58.4155, radioM: 900, cp: '1437', localidad: 'Capital Federal', peso: 3 },
  { nombre: 'Villa Soldati', lat: -34.6665, lng: -58.4385, radioM: 900, cp: '1439', localidad: 'Capital Federal', peso: 2 },
  { nombre: 'Barracas', lat: -34.6515, lng: -58.3905, radioM: 700, cp: '1288', localidad: 'Capital Federal', peso: 2 },
  { nombre: 'Parque Patricios', lat: -34.6385, lng: -58.4055, radioM: 600, cp: '1437', localidad: 'Capital Federal', peso: 1 },
]

/** Comercios: un tipo y los nombres que se le pueden dar (el barrio se agrega a las cadenas). */
export const COMERCIOS: { tipo: string; peso: number; nombres: string[]; cadena?: boolean }[] = [
  {
    tipo: 'Juguetería',
    peso: 6,
    nombres: [
      'Juguetería El Trencito',
      'Juguetería Rayuela',
      'Juguetería La Calesita',
      'Juguetería Pequeños Gigantes',
      'Juguetería Barrilete',
      'Juguetería Mundo Peque',
      'Juguetería Don Pirulo',
      'Juguetería El Arcón',
      'Juguetería Bichito de Luz',
      'Juguetería Los Patitos',
      'Juguetería Sueños de Colores',
      'Juguetería Tren de la Alegría',
      'Juguetería Kamishibai',
      'Juguetería Oso Goloso',
      'Juguetería La Rueda',
    ],
  },
  { tipo: 'Cadena', peso: 3, cadena: true, nombres: ['Jugar+', 'Planeta Juguete', 'Cotillón Arcoíris', 'Mundo Bebé Hogar', 'Kids Point', 'Hiper Familiar'] },
  { tipo: 'Bazar', peso: 3, nombres: ['Bazar Don Alberto', 'Bazar La Esquina', 'Bazar El Siglo', 'Bazar y Regalería Mirta', 'Bazar Los Hermanos', 'Bazar Todo Hogar', 'Bazar El Faro'] },
  { tipo: 'Librería', peso: 2, nombres: ['Librería y Juguetería Rayuela', 'Librería El Lápiz Feliz', 'Librería Escolar Garabatos', 'Librería La Tiza', 'Librería Papelitos'] },
  { tipo: 'Cotillón', peso: 2, nombres: ['Cotillón La Piñata', 'Cotillón Fiesta Loca', 'Cotillón Globolandia', 'Cotillón Serpentina'] },
  { tipo: 'Mayorista', peso: 2, nombres: ['Mayorista Once Kids', 'Distribuidora Del Centro', 'Mayorista Juguetes del Sur', 'Distribuidora Pirámide', 'Mayorista El Galpón'] },
  { tipo: 'Regalería', peso: 1, nombres: ['Regalería Mil Colores', 'Regalería El Moño', 'Regalería Detalles'] },
]

/** Clientes del interior que reciben por expreso (el camión lleva la carga al depósito del expreso). */
export const CLIENTES_INTERIOR: { nombre: string; ciudad: string; cp: string }[] = [
  { nombre: 'Juguetería El Molino', ciudad: 'Rosario', cp: '2000' },
  { nombre: 'Juguetería Los Pinos', ciudad: 'Córdoba', cp: '5000' },
  { nombre: 'Bazar Cordillera', ciudad: 'Mendoza', cp: '5500' },
  { nombre: 'Juguetería Norteña', ciudad: 'San Miguel de Tucumán', cp: '4000' },
  { nombre: 'Juguetería Patagonia Kids', ciudad: 'Neuquén', cp: '8300' },
  { nombre: 'Librería del Litoral', ciudad: 'Paraná', cp: '3100' },
  { nombre: 'Cotillón Salta Linda', ciudad: 'Salta', cp: '4400' },
  { nombre: 'Juguetería El Carrusel', ciudad: 'Mar del Plata', cp: '7600' },
  { nombre: 'Bazar Santa Fe', ciudad: 'Santa Fe', cp: '3000' },
  { nombre: 'Juguetería Arco Iris', ciudad: 'Bahía Blanca', cp: '8000' },
  { nombre: 'Juguetería Sol de Cuyo', ciudad: 'San Juan', cp: '5400' },
  { nombre: 'Mayorista Misiones', ciudad: 'Posadas', cp: '3300' },
  { nombre: 'Juguetería Pehuén', ciudad: 'Bariloche', cp: '8400' },
  { nombre: 'Regalería Corrientes', ciudad: 'Corrientes', cp: '3400' },
  { nombre: 'Juguetería La Rioja Kids', ciudad: 'La Rioja', cp: '5300' },
  { nombre: 'Bazar Chaqueño', ciudad: 'Resistencia', cp: '3500' },
]

/** Expresos de mentira (llevan la carga al interior). */
export const EXPRESOS = ['Expreso Ruta Azul', 'Transportes Pehuén Cargas', 'Expreso Delta Norte', 'Cargas Ñandú', 'Expreso Quebracho', 'Transporte Ceibo Sur', 'Expreso Puna', 'Transportes Yaguareté']

/** Las empresas que nos reparten (sus vehículos son los camiones de la demo). */
export const FLOTA: { empresa: string; vehiculos: { nombre: string; tipo: string; habilidades: string[]; capacidad: number | null; color?: string }[] }[] = [
  {
    empresa: 'Fletes Riachuelo',
    vehiculos: [
      { nombre: 'Camión FR 12', tipo: 'Chasis 12p', habilidades: [], capacidad: 220 },
      { nombre: 'Camión FR 15', tipo: 'Chasis 12p', habilidades: [], capacidad: 220 },
      { nombre: 'Semi FR 40', tipo: 'Semi', habilidades: ['semi'], capacidad: 380 },
    ],
  },
  {
    empresa: 'Logística Pampa Sur',
    vehiculos: [
      { nombre: 'Camión PS 7', tipo: 'Chasis 10p', habilidades: [], capacidad: 200 },
      { nombre: 'Camioneta PS 3', tipo: 'Utilitario', habilidades: ['entra_caba'], capacidad: 90 },
    ],
  },
  {
    empresa: 'Transportes Don Tito',
    vehiculos: [{ nombre: 'Camión DT 21', tipo: 'Chasis 12p', habilidades: [], capacidad: 230 }],
  },
]

export const CHOFERES = [
  'Carlos Gómez',
  'Walter Benítez',
  'Damián Ferreyra',
  'Sergio Aguirre',
  'Martín Sosa',
  'Hugo Medina',
  'Ezequiel Rojas',
  'Gustavo Peralta',
  'Diego Acosta',
  'Ramón Villalba',
]

/** Quién recibe en el comercio (la firma del remito). */
export const RECEPTORES = ['Mariela', 'Jorge (encargado)', 'Sofía', 'Luis', 'Paola', 'Don Alberto', 'Cecilia', 'Rubén (depósito)', 'Natalia', 'Fernando', 'Graciela', 'Matías']

/** Calles de respaldo (sin OSRM no hay nombre de calle). */
export const CALLES_RESPALDO = [
  'Av. Rivadavia',
  'Av. Corrientes',
  'Av. San Martín',
  'Av. Hipólito Yrigoyen',
  'Av. Mitre',
  'Belgrano',
  'Sarmiento',
  'Moreno',
  'Av. Gaona',
  'Av. Juan B. Justo',
  'Av. Maipú',
  'Av. Centenario',
  '9 de Julio',
  'Alsina',
]

/** "Avenida Rivadavia" → "Av. Rivadavia" (como se escribe en los remitos); "56 - Domingo Matheu" → "Domingo Matheu". */
export function abreviarCalle(nombre: string): string {
  return nombre
    .replace(/^\d+\s*-\s*/, '')
    .replace(/^Avenida\s+/i, 'Av. ')
    .replace(/^Calle\s+/i, '')
    .replace(/^Pasaje\s+/i, 'Pje. ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Patente al azar (formato nuevo: AB 123 CD). */
export function patente(azar: () => number): string {
  const l = () => String.fromCharCode(65 + Math.floor(azar() * 26))
  const n = () => String(Math.floor(azar() * 10))
  return `A${l()} ${n()}${n()}${n()} ${l()}${l()}`
}

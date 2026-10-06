-- Perfil de OSRM del TMS: el de auto de OSRM (car.lua) pero sólo con las calles que caen dentro del recorte.
--
-- El recorte es un GeoJSON con uno o más polígonos que tienen la propiedad "tms_recorte": true, y se le pasa a
-- osrm-extract con --location-dependent-data. Así no hace falta osmium ni ningún paquete del sistema para recortar
-- el AMBA del archivo de toda la Argentina: OSRM lee el país entero pero arma el mapa vial sólo con lo de adentro
-- (menos memoria al procesar y al servir, y tablas más rápidas).
--
-- Va en la misma carpeta que car.lua (OSRM agrega la carpeta del perfil al package.path de Lua). Sin el GeoJSON no
-- sirve: no quedaría ninguna calle; para no recortar, usar car.lua directo.
--
-- OSRM ubica cada calle por su último nodo (src/extractor/scripting_environment_lua.cpp): una calle que cruza el
-- borde queda entera adentro o entera afuera. Por eso el recorte va con margen alrededor de la zona de reparto.
local auto = require('car')
local procesar_calle = auto.process_way

auto.process_way = function(profile, way, result, relations)
  if way:get_location_tag('tms_recorte') == nil then
    return
  end
  return procesar_calle(profile, way, result, relations)
end

return auto

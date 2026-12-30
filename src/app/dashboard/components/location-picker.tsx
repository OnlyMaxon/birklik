import React from 'react'
import { CircleMarker, useMap, useMapEvents } from 'react-leaflet'
import { reverseAddressFrom } from '@birklik/core/utils/geocode'

/**
 * Props for the LocationPicker component
 * @typedef {Object} LocationPickerProps
 * @property {Object} coordinates - Current map coordinates
 * @property {number} coordinates.lat - Latitude
 * @property {number} coordinates.lng - Longitude
 * @property {Function} onChange - Callback when user clicks on map
 * @property {Function} [onAddressReverse] - Optional callback for reverse geocoding result
 */
interface LocationPickerProps {
  coordinates: { lat: number; lng: number }
  onChange: (coords: { lat: number; lng: number }) => void
  onAddressReverse?: (address: string) => void
}

/**
 * Default coordinates for Baku city center
 * @type {Object}
 * @readonly
 */
export const DEFAULT_COORDINATES = { lat: 40.4093, lng: 49.8671 }

// sanitizeApiResponse удалена 2026-12-29: очистка ответа переехала в ядро, в
// `reverseAddressFrom` — там же, где теперь выбирается поле адреса и
// проверяется страна. Снаружи её не звал никто.

/**
 * MapCenterUpdater - Updates map center when coordinates change
 * Hook-based component that works with react-leaflet useMap
 * @component
 * @param {Object} props - Component props
 * @param {Object} props.coordinates - Map center coordinates
 * @param {number} props.coordinates.lat - Latitude
 * @param {number} props.coordinates.lng - Longitude
 * @returns {null} No rendered output
 * @example
 * <MapCenterUpdater coordinates={{lat: 40.4, lng: 49.9}} />
 */
export const MapCenterUpdater: React.FC<{ coordinates: { lat: number; lng: number } }> = ({ coordinates }) => {
  const map = useMap()

  React.useEffect(() => {
    map.setView([coordinates.lat, coordinates.lng], map.getZoom(), { animate: true })
  }, [coordinates, map])

  return null
}

/**
 * LocationPicker - Interactive map marker for selecting property locations
 * Handles map clicks to update coordinates and performs reverse geocoding
 * to get address from coordinates. Uses OpenStreetMap Nominatim API.
 *
 * @component
 * @param {LocationPickerProps} props - Component properties
 * @param {Object} props.coordinates - Current marker position
 * @param {number} props.coordinates.lat - Latitude
 * @param {number} props.coordinates.lng - Longitude
 * @param {Function} props.onChange - Callback with new coordinates when map is clicked
 * @param {Function} [props.onAddressReverse] - Optional callback with reverse-geocoded address
 * @returns {React.ReactElement} Rendered circle marker
 * 
 * @example
 * const [coords, setCoords] = useState({lat: 40.4, lng: 49.9})
 * <LocationPicker 
 *   coordinates={coords}
 *   onChange={setCoords}
 *   onAddressReverse={(addr) => setAddress(addr)}
 * />
 *
 * @note Requires parent MapContainer from react-leaflet
 * @note Only geocodes locations in Azerbaijan
 * @note API requests timeout after 5 seconds
 */
export const LocationPicker: React.FC<LocationPickerProps> = ({ coordinates, onChange, onAddressReverse }) => {
  useMapEvents({
    click: (event) => {
      const newCoords = {
        lat: Number(event.latlng.lat.toFixed(6)),
        lng: Number(event.latlng.lng.toFixed(6))
      }
      onChange(newCoords)
      
      // Reverse geocode to get address
      if (onAddressReverse) {
        const controller = new AbortController()
        const timeoutId = setTimeout(() => controller.abort(), 5000)
        
        fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${newCoords.lat}&lon=${newCoords.lng}&zoom=18&addressdetails=1`, {
          signal: controller.signal,
          headers: {
            'Accept-Language': 'az,en;q=0.9'
          }
        })
          .then(res => res.json())
          .then(data => {
            clearTimeout(timeoutId)
            // ⚠️ Разбор ответа — ОБЩИЙ с приложением (`reverseAddressFrom` в
            // ядре). Он жил здесь, а приложение подставляло `display_name`
            // целиком: на одну и ту же точку сайт давал «Mərdəkan», а
            // приложение — «Baku Electronics, Almas İldırım küç., Mərdəkan,
            // 1044, Azərbaycan». Выбор поля, проверка страны и очистка ответа
            // теперь в одном месте. Найдено владельцем на сборке 1.0.19.
            const address = reverseAddressFrom(data)
            if (address) onAddressReverse(address)
          })
          .catch(() => {
            clearTimeout(timeoutId)
          })
      }
    }
  })

  return (
    <CircleMarker
      center={[coordinates.lat, coordinates.lng]}
      radius={10}
      pathOptions={{ color: '#1f62c7', fillColor: '#ffb703', fillOpacity: 0.95, weight: 3 }}
    />
  )
}

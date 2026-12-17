import hashlib
import logging
import os
from datetime import timedelta
from decimal import Decimal
from typing import Any, Dict, List, Optional

import requests
from django.conf import settings
from django.db import transaction
from django.utils import timezone

from delivery.models import NimbusAuthToken
from website.shipping_service import calculate_weight_bracket

logger = logging.getLogger(__name__)


class DeliveryProviderError(Exception):
    """Structured error raised by delivery provider adapters (NimbusPost or Mock)."""

    def __init__(self, message: str, code: str = 'PROVIDER_ERROR', status_code: int = 502, payload: Optional[dict] = None):
        super().__init__(message)
        self.message = message
        self.code = code
        self.status_code = status_code
        self.payload = payload or {}


def load_delivery_settings() -> Dict[str, Any]:
    """
    Dynamically reads Delivery/NimbusPost configuration from backend/.env and os.environ
    so credential updates apply without restarting the server process.
    """
    env_file = getattr(settings, 'BASE_DIR', None)
    if env_file:
        dot_env = env_file / '.env'
        if dot_env.exists():
            try:
                with open(dot_env, 'r', encoding='utf-8') as f:
                    for line in f:
                        line = line.strip()
                        if not line or line.startswith('#') or '=' not in line:
                            continue
                        k, v = line.split('=', 1)
                        k = k.strip()
                        v = v.strip().strip("'\"")
                        if k.startswith(('DELIVERY_', 'NIMBUSPOST_')):
                            os.environ[k] = v
            except Exception as exc:
                logger.warning(f"Could not reload delivery .env settings: {exc}")

    return {
        'provider_mode': os.getenv('DELIVERY_PROVIDER_MODE', 'mock').strip().lower() or 'mock',
        'base_url': os.getenv('NIMBUSPOST_BASE_URL', 'https://api.nimbuspost.com/v1').strip().rstrip('/'),
        'api_email': os.getenv('NIMBUSPOST_API_EMAIL', '').strip(),
        'api_password': os.getenv('NIMBUSPOST_API_PASSWORD', '').strip(),
        'api_key': os.getenv('NIMBUSPOST_API_KEY', '').strip(),
        'webhook_secret': os.getenv('NIMBUSPOST_WEBHOOK_SECRET', '').strip(),
        'default_warehouse': os.getenv('NIMBUSPOST_DEFAULT_WAREHOUSE_NAME', 'Bhopal Plaza').strip(),
        'timeout_seconds': int(os.getenv('NIMBUSPOST_TIMEOUT_SECONDS', 15) or 15),
        'default_tare_grams': int(os.getenv('NIMBUSPOST_DEFAULT_TARE_GRAMS', 50) or 50),
    }


class NimbusPostClient:
    """
    Production adapter for NimbusPost REST API v1 (https://api.nimbuspost.com/v1).
    Uses DB-backed token caching (`NimbusAuthToken`) so Gunicorn workers share tokens cleanly.
    """
    mode = 'nimbuspost'

    def __init__(self, config: Optional[Dict[str, Any]] = None):
        self.cfg = config or load_delivery_settings()
        self.base_url = self.cfg['base_url']
        self.timeout = self.cfg['timeout_seconds']

    def _get_auth_token(self, force_refresh: bool = False) -> str:
        # Support static API key if account uses direct token auth
        if self.cfg.get('api_key') and not (self.cfg.get('api_email') and self.cfg.get('api_password')):
            return self.cfg['api_key']

        email = self.cfg.get('api_email')
        password = self.cfg.get('api_password')
        if not email or not password:
            if self.cfg.get('api_key'):
                return self.cfg['api_key']
            raise DeliveryProviderError(
                "NimbusPost API credentials are not configured. Set NIMBUSPOST_API_EMAIL and NIMBUSPOST_API_PASSWORD (or NIMBUSPOST_API_KEY) in backend/.env.",
                code='NIMBUSPOST_NOT_CONFIGURED',
                status_code=503,
            )

        with transaction.atomic():
            token_row = NimbusAuthToken.objects.select_for_update().filter(provider_email=email).first()
            if not force_refresh and token_row and token_row.is_valid():
                return token_row.token

            try:
                resp = requests.post(
                    f"{self.base_url}/users/login",
                    json={'email': email, 'password': password},
                    headers={'Content-Type': 'application/json'},
                    timeout=self.timeout,
                )
            except requests.RequestException as exc:
                raise DeliveryProviderError(
                    f"Unable to reach NimbusPost login service: {exc}",
                    code='NIMBUSPOST_NETWORK_ERROR',
                    status_code=502,
                )

            try:
                body = resp.json()
            except ValueError:
                body = {}

            if resp.status_code != 200 or not body.get('status') or not body.get('data'):
                msg = body.get('message') or f"NimbusPost authentication failed (HTTP {resp.status_code})."
                raise DeliveryProviderError(msg, code='NIMBUSPOST_AUTH_FAILED', status_code=502, payload=body)

            new_token = str(body['data']).strip()
            expires_at = timezone.now() + timedelta(hours=23)
            if token_row:
                token_row.token = new_token
                token_row.expires_at = expires_at
                token_row.save(update_fields=['token', 'expires_at', 'updated_at'])
            else:
                NimbusAuthToken.objects.create(
                    provider_email=email,
                    token=new_token,
                    expires_at=expires_at,
                )
            return new_token

    def _request(self, method: str, path: str, payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        url = f"{self.base_url}/{path.lstrip('/')}"
        for attempt in range(2):
            token = self._get_auth_token(force_refresh=(attempt == 1))
            headers = {
                'Authorization': f'Bearer {token}',
                'Content-Type': 'application/json',
            }
            try:
                resp = requests.request(
                    method=method.upper(),
                    url=url,
                    json=payload if method.upper() != 'GET' else None,
                    params=payload if method.upper() == 'GET' else None,
                    headers=headers,
                    timeout=self.timeout,
                )
            except requests.Timeout:
                raise DeliveryProviderError(
                    f"NimbusPost request timed out ({self.timeout}s) for {path}.",
                    code='NIMBUSPOST_TIMEOUT',
                    status_code=504,
                )
            except requests.RequestException as exc:
                raise DeliveryProviderError(
                    f"NimbusPost network error: {exc}",
                    code='NIMBUSPOST_NETWORK_ERROR',
                    status_code=502,
                )

            if resp.status_code == 401 and attempt == 0 and self.cfg.get('api_email'):
                continue

            try:
                body = resp.json()
            except ValueError:
                body = {'raw_text': resp.text[:500]}

            if resp.status_code >= 400 or body.get('status') is False:
                err_msg = body.get('message') or body.get('error') or f"NimbusPost returned HTTP {resp.status_code}"
                raise DeliveryProviderError(
                    str(err_msg),
                    code='NIMBUSPOST_API_ERROR',
                    status_code=502,
                    payload=body if isinstance(body, dict) else {'body': body},
                )

            return body if isinstance(body, dict) else {'data': body}

        raise DeliveryProviderError("NimbusPost authorization retry exhausted.", code='NIMBUSPOST_AUTH_FAILED', status_code=502)

    def check_serviceability(
        self,
        origin_pincode: str,
        destination_pincode: str,
        payment_type: str,
        weight_grams: float,
        length_cm: float,
        breadth_cm: float,
        height_cm: float,
        order_amount: float,
    ) -> List[Dict[str, Any]]:
        payload = {
            'origin': str(origin_pincode),
            'destination': str(destination_pincode),
            'payment_type': 'cod' if payment_type.upper() == 'COD' else 'prepaid',
            'weight': max(1, int(round(weight_grams))),
            'length': max(1, round(float(length_cm), 2)),
            'breadth': max(1, round(float(breadth_cm), 2)),
            'height': max(1, round(float(height_cm), 2)),
            'order_amount': round(float(order_amount), 2),
        }
        res = self._request('POST', '/courier/serviceability', payload)
        raw_couriers = res.get('data') or []
        options: List[Dict[str, Any]] = []
        for entry in raw_couriers:
            if not isinstance(entry, dict):
                continue
            options.append({
                'courier_id': str(entry.get('id') or entry.get('courier_id') or ''),
                'courier_name': entry.get('name') or entry.get('courier_name') or 'Courier Partner',
                'freight_charges': float(entry.get('freight_charges') or entry.get('total_charges') or 0),
                'cod_charges': float(entry.get('cod_charges') or 0),
                'total_charges': float(entry.get('total_charges') or entry.get('freight_charges') or 0),
                'edd': entry.get('edd') or entry.get('estimated_delivery_date') or '',
                'min_weight_grams': float(entry.get('min_weight') or 0),
                'chargeable_weight_grams': float(entry.get('chargeable_weight') or weight_grams),
                'service_type': 'Air' if 'air' in str(entry.get('name', '')).lower() else 'Surface',
                'raw': entry,
            })
        options.sort(key=lambda x: x['total_charges'])
        return options

    def create_shipment(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        res = self._request('POST', '/shipments', payload)
        data = res.get('data') or {}
        if isinstance(data, list) and data:
            data = data[0]
        return {
            'nimbus_order_id': str(data.get('order_id') or ''),
            'nimbus_shipment_id': str(data.get('shipment_id') or ''),
            'awb_number': str(data.get('awb_number') or data.get('awb') or ''),
            'courier_id': str(data.get('courier_id') or payload.get('courier_id') or ''),
            'courier_name': str(data.get('courier_name') or ''),
            'routing_code': str(data.get('routing_code') or ''),
            'label_url': str(data.get('label') or data.get('label_url') or ''),
            'manifest_url': str(data.get('manifest') or data.get('manifest_url') or ''),
            'etd': str(data.get('edd') or data.get('etd') or ''),
            'freight_charge': data.get('freight_charges') or data.get('shipping_charges'),
            'raw': res,
        }

    def generate_manifest(self, awbs: List[str]) -> Dict[str, Any]:
        res = self._request('POST', '/shipments/manifest', {'awbs': awbs})
        data = res.get('data') or {}
        return {
            'manifest_url': str(data.get('manifest_url') or data.get('url') or res.get('data') or ''),
            'raw': res,
        }

    def fetch_label(self, shipment_id: str) -> str:
        res = self._request('POST', '/shipments/label', {'shipment_id': shipment_id})
        data = res.get('data') or {}
        if isinstance(data, str):
            return data
        return str(data.get('label_url') or data.get('label') or '')

    def track_shipment(self, awb: str) -> Dict[str, Any]:
        res = self._request('GET', f'/shipments/track/{awb}')
        data = res.get('data') or {}
        return {
            'awb_number': str(data.get('awb_number') or data.get('awb') or awb),
            'current_status': str(data.get('status') or data.get('current_status') or ''),
            'etd': str(data.get('edd') or data.get('etd') or ''),
            'scans': data.get('history') or data.get('scans') or [],
            'raw': res,
        }

    def cancel_shipment(self, awb: str) -> Dict[str, Any]:
        res = self._request('POST', '/shipments/cancel', {'awb': awb})
        return {'cancelled': True, 'raw': res}


class MockDeliveryClient:
    """
    Deterministic Sandbox/Mock delivery adapter used when DELIVERY_PROVIDER_MODE='mock'.
    Enables full end-to-end employee approval, AWB generation, manifest, and 4x6 receipt
    printing before NimbusPost API credentials are configured.
    """
    mode = 'mock'

    def check_serviceability(
        self,
        origin_pincode: str,
        destination_pincode: str,
        payment_type: str,
        weight_grams: float,
        length_cm: float,
        breadth_cm: float,
        height_cm: float,
        order_amount: float,
    ) -> List[Dict[str, Any]]:
        quote = calculate_weight_bracket(weight_grams, pincode=destination_pincode, packaging_tare_grams=0)
        base_fee = float(quote.get('shipping_fee') or 49.0)
        cod_fee = 25.0 if payment_type.upper() == 'COD' else 0.0
        zone = quote.get('zone', 'D')
        edd_days = '1-2 Days' if zone == 'A' else '2-3 Days' if zone == 'B' else '3-5 Days'

        return [
            {
                'courier_id': 'mock_delhivery_surface',
                'courier_name': 'Delhivery Surface (Sandbox)',
                'freight_charges': round(base_fee, 2),
                'cod_charges': cod_fee,
                'total_charges': round(base_fee + cod_fee, 2),
                'edd': edd_days,
                'min_weight_grams': quote.get('bracket_min_grams', 0),
                'chargeable_weight_grams': quote.get('chargeable_weight_grams', weight_grams),
                'service_type': 'Surface',
                'zone': zone,
            },
            {
                'courier_id': 'mock_xpressbees_surface',
                'courier_name': 'Xpressbees Surface (Sandbox)',
                'freight_charges': round(max(25.0, base_fee - 2.0), 2),
                'cod_charges': cod_fee,
                'total_charges': round(max(25.0, base_fee - 2.0) + cod_fee, 2),
                'edd': edd_days,
                'min_weight_grams': quote.get('bracket_min_grams', 0),
                'chargeable_weight_grams': quote.get('chargeable_weight_grams', weight_grams),
                'service_type': 'Surface',
                'zone': zone,
            },
            {
                'courier_id': 'mock_bluedart_air',
                'courier_name': 'BlueDart Air Express (Sandbox)',
                'freight_charges': round(base_fee * 1.45, 2),
                'cod_charges': cod_fee,
                'total_charges': round((base_fee * 1.45) + cod_fee, 2),
                'edd': '1-2 Days',
                'min_weight_grams': quote.get('bracket_min_grams', 0),
                'chargeable_weight_grams': quote.get('chargeable_weight_grams', weight_grams),
                'service_type': 'Air',
                'zone': zone,
            },
        ]

    def create_shipment(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        order_num = str(payload.get('order_number') or 'WS')
        digest = hashlib.sha256(f"{order_num}:{timezone.now().timestamp()}".encode('utf-8')).hexdigest()[:10].upper()
        awb = f"NP{digest}"
        courier_id = str(payload.get('courier_id') or 'mock_delhivery_surface')
        courier_map = {
            'mock_delhivery_surface': 'Delhivery Surface (Sandbox)',
            'mock_xpressbees_surface': 'Xpressbees Surface (Sandbox)',
            'mock_bluedart_air': 'BlueDart Air Express (Sandbox)',
        }
        courier_name = courier_map.get(courier_id, 'NimbusPost Recommended Courier (Sandbox)')
        consignee = payload.get('consignee') or {}
        dest_pin = str(consignee.get('pincode') or '462001')
        quote = calculate_weight_bracket(float(payload.get('package_weight') or 500), pincode=dest_pin, packaging_tare_grams=0)

        return {
            'nimbus_order_id': f"NPO-{digest[:8]}",
            'nimbus_shipment_id': f"NPS-{digest[:8]}",
            'awb_number': awb,
            'courier_id': courier_id,
            'courier_name': courier_name,
            'routing_code': f"BPL/{dest_pin[:3]}/Z{quote.get('zone', 'D')}",
            'label_url': '',
            'manifest_url': '',
            'etd': (timezone.localdate() + timedelta(days=3)).strftime('%Y-%m-%d'),
            'freight_charge': quote.get('shipping_fee') or 49.0,
            'raw': {'mock': True, 'status': True, 'awb': awb},
        }

    def generate_manifest(self, awbs: List[str]) -> Dict[str, Any]:
        return {
            'manifest_url': '',
            'raw': {'mock': True, 'manifested_awbs': awbs},
        }

    def fetch_label(self, shipment_id: str) -> str:
        return ''

    def track_shipment(self, awb: str) -> Dict[str, Any]:
        return {
            'awb_number': awb,
            'current_status': 'BOOKED',
            'etd': '',
            'scans': [],
            'raw': {'mock': True},
        }

    def cancel_shipment(self, awb: str) -> Dict[str, Any]:
        return {'cancelled': True, 'raw': {'mock': True, 'awb': awb}}


def get_delivery_provider():
    cfg = load_delivery_settings()
    if cfg['provider_mode'] == 'nimbuspost':
        return NimbusPostClient(cfg)
    return MockDeliveryClient()

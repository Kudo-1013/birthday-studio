UPDATE app_state
SET payload = jsonb_set(
      jsonb_set(
        jsonb_set(payload, '{orders}', '[]'::jsonb, true),
        '{entitlements}', '{}'::jsonb, true
      ),
      '{alipayNotifyEvents}', '{}'::jsonb, true
    ),
    version = version + 1,
    updated_at = NOW()
WHERE id = 'main'
  AND payload->'orders' @> '[{"orderId": "ORD202612100528385EU2"}]'::jsonb;

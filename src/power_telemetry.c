/* SPDX-License-Identifier: MIT */
/* USB power telemetry: nice!nano's charger status pin only drives its LED.
 * VBUS detection remains available even when the peripheral USB stack is off.
 * Wire format v1: [version=1, left USB (0/1), right USB (0/1/255 unknown)].
 */
#include <string.h>
#include <zephyr/init.h>
#include <zephyr/kernel.h>
#include <zephyr/bluetooth/gatt.h>
#include <zephyr/sys/atomic.h>
#include <hal/nrf_power.h>
#include <zmk/event_manager.h>

#define POWER_UUID(n) BT_UUID_128_ENCODE(n, 0xc047, 0x4f38, 0x9a7e, 0xa817fd523e10)
/* Relay names are capped at CONFIG_ZMK_SPLIT_RELAY_EVENT_TYPE_NAME_LEN bytes
 * including the terminator (4 by default). A longer name is silently cut on
 * the peripheral and never matches on the central. */
#define POWER_RELAY_ID "pwr"
BUILD_ASSERT(sizeof(POWER_RELAY_ID) <= CONFIG_ZMK_SPLIT_RELAY_EVENT_TYPE_NAME_LEN,
             "power relay name too long for split relay events");
#define POWER_UNKNOWN 255
/* The right half resends at least this often, and the left half forgets its
 * value after missing about three resends, so a disconnected right half reads
 * as unknown instead of keeping its last state. */
#define POWER_HEARTBEAT_MS 10000
#define POWER_STALE_MS 35000

static uint8_t usb_powered(void) {
    return (NRF_POWER->USBREGSTATUS & POWER_USBREGSTATUS_VBUSDETECT_Msk) ? 1 : 0;
}

#if IS_ENABLED(CONFIG_ZMK_SPLIT_ROLE_CENTRAL)

static atomic_t right_power = ATOMIC_INIT(POWER_UNKNOWN);
static atomic_t right_seen_ms;

static ssize_t read_power(struct bt_conn *conn, const struct bt_gatt_attr *attr,
                          void *buf, uint16_t len, uint16_t offset) {
    uint32_t age = k_uptime_get_32() - (uint32_t)atomic_get(&right_seen_ms);
    uint8_t values[] = {1, usb_powered(),
                        age <= POWER_STALE_MS ? atomic_get(&right_power) : POWER_UNKNOWN};
    return bt_gatt_attr_read(conn, attr, buf, len, offset, values, sizeof(values));
}

BT_GATT_SERVICE_DEFINE(corne_power,
    BT_GATT_PRIMARY_SERVICE(BT_UUID_DECLARE_128(POWER_UUID(0x43524e00))),
    BT_GATT_CHARACTERISTIC(BT_UUID_DECLARE_128(POWER_UUID(0x43524e01)),
                           BT_GATT_CHRC_READ, BT_GATT_PERM_READ_ENCRYPT,
                           read_power, NULL, NULL));

static int power_relay_listener(const zmk_event_t *eh) {
    const struct zmk_relay_event_received *ev = as_zmk_relay_event_received(eh);
    if (ev && ev->source == 0 && strcmp(ev->event_name, POWER_RELAY_ID) == 0 &&
        ev->event_data_size == 1 && ev->event_data[0] <= 1) {
        atomic_set(&right_power, ev->event_data[0]);
        atomic_set(&right_seen_ms, k_uptime_get_32());
        return ZMK_EV_EVENT_HANDLED;
    }
    return ZMK_EV_EVENT_BUBBLE;
}

ZMK_LISTENER(corne_power_relay, power_relay_listener);
ZMK_SUBSCRIPTION(corne_power_relay, zmk_relay_event_received);

#else

#include <zmk/split/peripheral.h>
#include <zmk/events/split_peripheral_status_changed.h>

#define POWER_POLL_MS 2000
/* The split link reports "connected" before the left half has subscribed to
 * relay events, and a notification sent in that gap is dropped without an
 * error. Repeat the report for a few polls after every (re)connect so one of
 * them lands once the subscription is in place. */
#define POWER_CONNECT_BURST 5

static uint8_t last_power = POWER_UNKNOWN;
static int64_t last_report_ms;
static atomic_t burst = ATOMIC_INIT(POWER_CONNECT_BURST);

static void report_power(struct k_work *work);
K_WORK_DELAYABLE_DEFINE(power_work, report_power);

static void report_power(struct k_work *work) {
    uint8_t powered = usb_powered();
    int64_t now = k_uptime_get();
    bool bursting = atomic_get(&burst) > 0;
    if (bursting || powered != last_power || now - last_report_ms >= POWER_HEARTBEAT_MS) {
        struct zmk_split_transport_peripheral_event ev = {
            .type = ZMK_SPLIT_TRANSPORT_PERIPHERAL_EVENT_TYPE_RELAY_EVENT,
            .data.relay_event = {
                .header.event_data_size = 1,
                .event_type = POWER_RELAY_ID,
                .event_data = {powered},
            },
        };
        if (zmk_split_peripheral_report_event(&ev) == 0) {
            last_power = powered;
            last_report_ms = now;
            if (bursting) {
                atomic_dec(&burst);
            }
        }
    }
    k_work_reschedule(&power_work, K_MSEC(POWER_POLL_MS));
}

static int power_connected(const zmk_event_t *eh) {
    const struct zmk_split_peripheral_status_changed *ev = as_zmk_split_peripheral_status_changed(eh);
    if (ev && ev->connected) {
        atomic_set(&burst, POWER_CONNECT_BURST);
        k_work_reschedule(&power_work, K_NO_WAIT);
    }
    return ZMK_EV_EVENT_BUBBLE;
}

ZMK_LISTENER(corne_power_connected, power_connected);
ZMK_SUBSCRIPTION(corne_power_connected, zmk_split_peripheral_status_changed);

static int power_init(void) {
    k_work_reschedule(&power_work, K_NO_WAIT);
    return 0;
}

SYS_INIT(power_init, APPLICATION, CONFIG_APPLICATION_INIT_PRIORITY);
#endif

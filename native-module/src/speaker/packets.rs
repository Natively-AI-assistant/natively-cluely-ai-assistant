//! One wake-up of the Windows loopback: every packet that is there, not one.
//! Pure, tested on every platform; only windows.rs uses it.
//!
//! WASAPI's event resets itself, so two engine periods that pass before the
//! capture thread wakes are one event. Reading one packet per event left the
//! second in the endpoint buffer for good. That buffer holds two or three: once
//! it was full, every further late wake-up lost 10 ms of the meeting's sound.

/// Reads until no packet waits. `waiting` is the size of the next packet in
/// frames (`None`: not a shared stream, which has no packets to count).
pub fn read_waiting_packets<E>(
    mut waiting: impl FnMut() -> Result<Option<u32>, E>,
    mut read: impl FnMut() -> Result<(), E>,
) -> Result<(), E> {
    while waiting()?.is_some_and(|frames| frames > 0) {
        read()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::VecDeque;

    /// The endpoint buffer: the engine adds a packet per period and loses it when the buffer is full.
    struct Endpoint {
        packets: VecDeque<u32>,
        next: u32,
        lost: u32,
    }
    impl Endpoint {
        fn period(&mut self) {
            self.next += 1;
            if self.packets.len() < 3 {
                self.packets.push_back(self.next);
            } else {
                self.lost += 1;
            }
        }
    }

    fn wake(endpoint: &RefCell<Endpoint>, heard: &mut Vec<u32>) -> Result<(), &'static str> {
        read_waiting_packets(
            || Ok(Some(endpoint.borrow().packets.front().map_or(0, |_| 480))),
            || {
                heard.extend(endpoint.borrow_mut().packets.pop_front());
                Ok(())
            },
        )
    }

    #[test]
    fn late_wake_ups_lose_nothing() {
        let endpoint = RefCell::new(Endpoint { packets: VecDeque::new(), next: 0, lost: 0 });
        let mut heard = Vec::new();
        // Every tenth wake-up is one period late: two packets, one event.
        for n in 1..=200 {
            endpoint.borrow_mut().period();
            if n % 10 == 0 {
                endpoint.borrow_mut().period();
            }
            wake(&endpoint, &mut heard).unwrap();
        }
        assert_eq!(endpoint.borrow().lost, 0);
        assert_eq!(heard, (1..=220).collect::<Vec<_>>());
    }

    #[test]
    fn an_event_without_a_packet_reads_nothing() {
        for size in [Some(0), None] {
            let mut reads = 0;
            read_waiting_packets::<()>(|| Ok(size), || { reads += 1; Ok(()) }).unwrap();
            assert_eq!(reads, 0);
        }
    }

    #[test]
    fn a_device_that_is_gone_ends_the_reading() {
        assert_eq!(read_waiting_packets(|| Err("gone"), || Ok(())), Err("gone"));
        assert_eq!(read_waiting_packets(|| Ok(Some(480)), || Err("gone")), Err("gone"));
    }
}

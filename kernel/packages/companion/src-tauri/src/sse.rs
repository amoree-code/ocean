//! A line-by-line parser for the Server-Sent Events stream of `GET /events`
//! (`event: <type>` and `data: <json>` lines, a blank line ends one event, `:` lines are comments).

#[derive(Debug, PartialEq, Eq)]
pub struct SseEvent {
    pub name: String,
    pub data: String,
}

#[derive(Default)]
pub struct SseParser {
    name: Option<String>,
    data: Vec<String>,
}

impl SseParser {
    /// Feed one line without its line ending. Returns an event when a blank line completes one.
    pub fn push_line(&mut self, line: &str) -> Option<SseEvent> {
        if line.is_empty() {
            let name = self.name.take();
            if self.data.is_empty() {
                return None;
            }
            let data = std::mem::take(&mut self.data).join("\n");
            return Some(SseEvent {
                name: name.unwrap_or_else(|| "message".to_string()),
                data,
            });
        }
        if line.starts_with(':') {
            return None;
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" => self.name = Some(value.to_string()),
            "data" => self.data.push(value.to_string()),
            _ => {}
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::{SseEvent, SseParser};

    fn feed(lines: &[&str]) -> Vec<SseEvent> {
        let mut parser = SseParser::default();
        lines.iter().filter_map(|l| parser.push_line(l)).collect()
    }

    #[test]
    fn parses_the_servers_framing() {
        let events = feed(&[
            "event: ready",
            r#"data: {"at":"2026-12-03T00:00:00Z"}"#,
            "",
            ": keep-alive",
            "",
            "event: queue",
            r#"data: {"ids":["a"]}"#,
            "",
        ]);
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].name, "ready");
        assert_eq!(events[1].data, r#"{"ids":["a"]}"#);
    }

    #[test]
    fn a_comment_or_blank_line_alone_is_not_an_event() {
        assert!(feed(&[": keep-alive", "", ""]).is_empty());
    }

    #[test]
    fn an_event_without_a_name_is_a_message_and_data_lines_join() {
        let events = feed(&["data: a", "data: b", ""]);
        assert_eq!(
            events,
            vec![SseEvent { name: "message".into(), data: "a\nb".into() }]
        );
    }

    #[test]
    fn the_name_does_not_leak_into_the_next_event() {
        let events = feed(&["event: run", "data: 1", "", "data: 2", ""]);
        assert_eq!(events[1].name, "message");
    }
}

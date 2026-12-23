import { describe, it, expect } from 'vitest';
import { frameComment, frameEvent } from '../src/sse/sse.frame.js';

describe('frameEvent', () => {
  it('emits id, event, and JSON data lines in wire order', () => {
    expect(frameEvent({ id: 7, event: 'feed', data: { message: 'hi' } })).toBe('id: 7\nevent: feed\ndata: {"message":"hi"}\n\n');
  });

  it('omits every field that was not supplied', () => {
    expect(frameEvent({ data: { a: 1 } })).toBe('data: {"a":1}\n\n');
    expect(frameEvent({})).toBe('\n');
  });

  it('includes a retry line when given', () => {
    expect(frameEvent({ retry: 5000, data: 'x' })).toBe('retry: 5000\ndata: x\n\n');
  });

  it('sends a string payload verbatim, splitting it across data lines', () => {
    expect(frameEvent({ data: 'one\ntwo' })).toBe('data: one\ndata: two\n\n');
  });

  it('splits a payload at a bare carriage return, which clients read as a line ending', () => {
    expect(frameEvent({ data: 'hi\rid: 999\r\nevent: admin' })).toBe('data: hi\ndata: id: 999\ndata: event: admin\n\n');
  });

  it('keeps an id or event name from starting another field', () => {
    expect(frameEvent({ id: '7\rdata: a\0', event: 'chat\r\ndata: forged' })).toBe('id: 7data: a\nevent: chatdata: forged\n\n');
  });
});

describe('frameComment', () => {
  it('formats a comment line', () => {
    expect(frameComment('ping')).toBe(': ping\n\n');
  });

  it('keeps every line of the text a comment', () => {
    expect(frameComment('a\rdata: forged\nb')).toBe(': a\n: data: forged\n: b\n\n');
  });
});

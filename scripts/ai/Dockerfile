FROM mcr.microsoft.com/playwright/python:v1.65.0-noble
RUN pip install --no-cache-dir playwright==1.65.0
COPY browser.py /browser.py
USER pwuser
CMD ["python", "-u", "/browser.py"]
